/**
 * Rule tests for the draft engine. Pure logic, no server or network.
 * Run with: npm test
 */
import {
  emptyRoom, readPlayer, archiveSeason, type Player, type Room, type Drafter,
} from './types';
import { slotOnClock, totalPicks } from './snake';
import { countRoster, hasRoomFor, ROSTER_SIZE, START_DELAY_SECONDS } from './roster';
import {
  applyPick, runAutopickIfExpired, onClockDrafter, applyUndo, buildArchive,
  canAdminister, commissionerIsStale, inStartGrace, toPublicRoom, autopickDue, withDrafted,
  requireResetter, DraftError,
} from './draft';
import { seasonOf, parseSeason, MIN_SEASON } from './season';
import { comparePlayers } from './sortPlayers';
import { resolveViewer } from './viewer';
import { needsSaving } from './archiving';
import { COMMISSIONER_IDLE_MS } from './roster';

let passed = 0;
let failed = 0;

function ok(label: string, cond: boolean, detail = '') {
  if (cond) {
    passed++;
    console.log(`  PASS  ${label}`);
  } else {
    failed++;
    console.log(`  FAIL  ${label}${detail ? ' -- ' + detail : ''}`);
  }
}

function eq(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  ok(label, a === e, `got ${a}, expected ${e}`);
}

function throws(label: string, fn: () => void, expectMatch?: RegExp) {
  try {
    fn();
    failed++;
    console.log(`  FAIL  ${label} -- expected a throw, got none`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (expectMatch && !expectMatch.test(msg)) {
      failed++;
      console.log(`  FAIL  ${label} -- threw "${msg}", expected /${expectMatch.source}/`);
    } else {
      passed++;
      console.log(`  PASS  ${label} (${msg})`);
    }
  }
}

// ---------- fixtures ----------

function mkPlayer(id: number, pos: Player['pos'], rank: number): Player {
  return {
    id, name: `${pos}${id}`, pos, proTeam: 'XX', bye: 9,
    espnRank: rank, adp: rank, auctionValue: 1,
    proj: 100, prevActual: 100, injuryStatus: 'ACTIVE', percentOwned: 50,
  };
}

// Deep pool so autopick always has something legal at every position.
const players: Player[] = [];
let pid = 1;
let rank = 1;
for (let i = 0; i < 12; i++) {
  players.push(mkPlayer(pid++, 'QB', rank++));
  players.push(mkPlayer(pid++, 'RB', rank++));
  players.push(mkPlayer(pid++, 'WR', rank++));
  players.push(mkPlayer(pid++, 'TE', rank++));
  players.push(mkPlayer(pid++, 'K', rank++));
}
players.sort((a, b) => (a.espnRank ?? 0) - (b.espnRank ?? 0));
const byId = new Map(players.map((p) => [p.id, p]));

function mkRoom(n: number): Room {
  const room = emptyRoom();
  room.drafters = Array.from({ length: n }, (_, i): Drafter => ({
    id: `d${i + 1}`, name: `Drafter ${i + 1}`, slot: i + 1,
    token: `t${i + 1}`, joinedAt: Date.now(),
  }));
  room.commissionerId = 'd1';
  room.status = 'active';
  room.startedAt = Date.now();
  room.deadline = Date.now() + 90_000;
  return room;
}

/** First available player of a position that is not yet taken. */
function pickIdFor(room: Room, pos: Player['pos']): number {
  const taken = new Set(room.picks.map((p) => p.playerId));
  const p = players.find((x) => x.pos === pos && !taken.has(x.id));
  if (!p) throw new Error(`fixture exhausted for ${pos}`);
  return p.id;
}

// ---------- snake order ----------

console.log('\nsnake order');
{
  const n = 3;
  const seq = Array.from({ length: 9 }, (_, i) => slotOnClock(i, n));
  eq('3 drafters, first 9 picks snake 1-2-3-3-2-1-1-2-3', seq, [1, 2, 3, 3, 2, 1, 1, 2, 3]);
  eq('10 drafters -> 70 total picks', totalPicks(10), 70);
  eq('roster size is 7', ROSTER_SIZE, 7);
  eq('round 2 reverses for 10 drafters', slotOnClock(10, 10), 10);
  eq('round 3 restarts at slot 1', slotOnClock(20, 10), 1);
}

// ---------- turn enforcement ----------

console.log('\nturn enforcement');
{
  const room = mkRoom(3);
  eq('slot 1 is on the clock first', onClockDrafter(room)?.id, 'd1');

  throws(
    'drafter 2 cannot pick on drafter 1 turn',
    () => applyPick(room, 'd2', pickIdFor(room, 'RB'), byId, false),
    /not your turn/i
  );

  applyPick(room, 'd1', pickIdFor(room, 'RB'), byId, false);
  eq('after pick 1, slot 2 is up', onClockDrafter(room)?.id, 'd2');

  throws(
    'unknown drafter is rejected',
    () => applyPick(room, 'ghost', pickIdFor(room, 'RB'), byId, false),
    /unknown drafter/i
  );

  const dupe = room.picks[0].playerId;
  applyPick(room, 'd2', pickIdFor(room, 'WR'), byId, false);
  throws(
    'a drafted player cannot be taken again',
    () => applyPick(room, 'd3', dupe, byId, false),
    /already drafted/i
  );

  throws(
    'a player outside the pool is rejected',
    () => applyPick(room, 'd3', 999999, byId, false),
    /not in the available pool/i
  );
}

// ---------- roster limits ----------

console.log('\nroster limits (1 QB / 2 RB / 3 TE-WR / 1 K)');
{
  const room = mkRoom(1); // solo room makes it always this drafter's turn
  const me = 'd1';

  applyPick(room, me, pickIdFor(room, 'RB'), byId, false);
  applyPick(room, me, pickIdFor(room, 'RB'), byId, false);
  throws(
    'third RB is blocked (limit 2)',
    () => applyPick(room, me, pickIdFor(room, 'RB'), byId, false),
    /RB slots are already full/i
  );

  applyPick(room, me, pickIdFor(room, 'QB'), byId, false);
  throws(
    'second QB is blocked (limit 1)',
    () => applyPick(room, me, pickIdFor(room, 'QB'), byId, false),
    /QB slots are already full/i
  );

  // WR and TE share one 3-slot pool.
  applyPick(room, me, pickIdFor(room, 'WR'), byId, false);
  applyPick(room, me, pickIdFor(room, 'TE'), byId, false);
  applyPick(room, me, pickIdFor(room, 'WR'), byId, false);

  const counts = countRoster(room.picks, me, byId);
  eq('TE and WR both consumed the shared pool', counts.TEWR, 3);
  ok('a 4th WR no longer fits', !hasRoomFor('WR', counts));
  ok('a 4th TE no longer fits either', !hasRoomFor('TE', counts));
  ok('K still fits', hasRoomFor('K', counts));

  // Six legal picks so far (the two rejected ones never counted). The kicker
  // is the 7th and last slot, so completion should trip exactly here.
  eq('still active with one slot open', room.status, 'active');
  applyPick(room, me, pickIdFor(room, 'K'), byId, false);

  eq('room completed after 7 picks', room.status, 'complete');
  eq('deadline cleared on completion', room.deadline, null);
  throws(
    'no picks accepted once complete',
    () => applyPick(room, me, pickIdFor(room, 'K'), byId, false),
    /not running/i
  );
}

// ---------- autopick ----------

console.log('\nopening grace period');
{
  const room = mkRoom(3);
  // Exactly what the start route does.
  room.startsAt = Date.now() + START_DELAY_SECONDS * 1000;
  room.deadline = room.startsAt + room.pickSeconds * 1000;

  eq('grace is 30 seconds', START_DELAY_SECONDS, 30);

  throws(
    'the first drafter cannot pick during the grace period',
    () => applyPick(room, 'd1', pickIdFor(room, 'RB'), byId, false),
    /starts in \d+s/i
  );

  eq('autopick cannot fire during the grace period',
    runAutopickIfExpired(room, players, byId), null);

  ok('the first clock is a full pick length after the grace, not shortened',
    room.deadline - room.startsAt === room.pickSeconds * 1000);

  // Grace elapsed.
  room.startsAt = Date.now() - 1;
  const pick = applyPick(room, 'd1', pickIdFor(room, 'RB'), byId, false);
  eq('drafting works once the grace has passed', pick.overall, 1);
  eq('and it is still slot 1 on the clock', pick.slot, 1);
}

console.log('\npause');
{
  const room = mkRoom(3);

  // Pausing is modelled the way the route does it: flag set, clock cleared.
  room.paused = true;
  room.deadline = null;

  throws(
    'nobody can draft while paused',
    () => applyPick(room, 'd1', pickIdFor(room, 'RB'), byId, false),
    /paused/i
  );

  eq('autopick never fires while paused',
    runAutopickIfExpired(room, players, byId), null);

  // Even with an expired deadline left behind, a paused room must not autopick.
  room.deadline = Date.now() - 5000;
  eq('an expired clock cannot autopick a paused draft',
    runAutopickIfExpired(room, players, byId), null);
  eq('no picks were made while paused', room.picks.length, 0);

  // Unpausing restores a FULL clock, not whatever was left.
  room.paused = false;
  room.deadline = Date.now() + room.pickSeconds * 1000;
  const remaining = Math.round((room.deadline - Date.now()) / 1000);
  eq('unpause resets the clock to the maximum', remaining, room.pickSeconds);

  const pick = applyPick(room, 'd1', pickIdFor(room, 'RB'), byId, false);
  eq('drafting works again after unpause', pick.overall, 1);
  eq('the clock still belonged to slot 1', pick.slot, 1);
}

console.log('\nautopick');
{
  const room = mkRoom(3);

  eq('no autopick while the clock is still running',
    runAutopickIfExpired(room, players, byId), null);

  room.deadline = Date.now() - 1;
  const auto = runAutopickIfExpired(room, players, byId);
  ok('autopick fired once the clock expired', auto !== null);
  eq('autopick was charged to the drafter on the clock', auto?.drafterId, 'd1');
  ok('autopick is flagged as automatic', auto?.auto === true);
  eq('autopick took the best-ranked player', auto?.playerId, players[0].id);
  ok('a fresh deadline was set for the next drafter',
    room.deadline !== null && room.deadline > Date.now());

  eq('clock moved on to slot 2', onClockDrafter(room)?.id, 'd2');
}

// ---------- autopick respects roster limits ----------

console.log('\nautopick respects roster limits');
{
  const room = mkRoom(1);
  const me = 'd1';
  // Fill both RB slots so autopick must skip every remaining RB.
  applyPick(room, me, pickIdFor(room, 'RB'), byId, false);
  applyPick(room, me, pickIdFor(room, 'RB'), byId, false);

  room.deadline = Date.now() - 1;
  const auto = runAutopickIfExpired(room, players, byId);
  ok('autopick made a pick', auto !== null);
  const chosen = byId.get(auto!.playerId)!;
  ok(`autopick skipped RB and took a ${chosen.pos}`, chosen.pos !== 'RB');
}

// ---------- full draft ----------

console.log('\nfull draft to completion');
{
  const room = mkRoom(4);
  const want = totalPicks(4); // 4 x 7 = 28
  let guard = 0;
  while (room.status === 'active' && guard++ < 200) {
    room.deadline = Date.now() - 1;
    if (!runAutopickIfExpired(room, players, byId)) break;
  }
  eq('every pick was made', room.picks.length, want);
  eq('draft reports complete', room.status, 'complete');

  const ids = room.picks.map((p) => p.playerId);
  eq('no player was drafted twice', new Set(ids).size, ids.length);

  for (const d of room.drafters) {
    const c = countRoster(room.picks, d.id, byId);
    eq(`${d.name} roster is legal`, [c.QB, c.RB, c.TEWR, c.K], [1, 2, 3, 1]);
  }
}

// ---------- undo ----------

console.log('\nundo, paused only');
{
  const room = mkRoom(3);
  applyPick(room, 'd1', pickIdFor(room, 'RB'), byId, false);
  applyPick(room, 'd2', pickIdFor(room, 'RB'), byId, false);

  throws('refuses while the draft is running', () => applyUndo(room),
    /Pause the draft/);
  eq('nothing was popped', room.picks.length, 2);

  room.paused = true;
  room.deadline = null;
  const undone = applyUndo(room);
  eq('popped the last pick only', room.picks.length, 1);
  eq('popped the right one', undone.drafterId, 'd2');
  eq('the remaining pick is the first', room.picks[0].drafterId, 'd1');
  eq('still paused afterwards', room.paused, true);
  eq('no clock is running', room.deadline, null);

  // Numbering is derived from picks.length, so the next pick must reuse it.
  // Unpausing first is the real flow: undo leaves the clock stopped.
  room.paused = false;
  room.deadline = Date.now() + 90_000;
  const next = applyPick(room, 'd2', pickIdFor(room, 'WR'), byId, false);
  eq('overall numbering stays contiguous', next.overall, 2);

  room.paused = true;
  room.deadline = null;
  applyUndo(room);
  applyUndo(room);
  throws('refuses when there is nothing left', () => applyUndo(room), /no picks/);
}

console.log('\nundo re-opens a completed draft');
{
  const room = mkRoom(1);
  room.paused = false;
  const want = totalPicks(1);
  let guard = 0;
  while (room.status === 'active' && guard++ < 50) {
    room.deadline = Date.now() - 1;
    if (!runAutopickIfExpired(room, players, byId)) break;
  }
  eq('draft finished', room.status, 'complete');

  // A complete draft cannot be paused at all, so undo has to accept it
  // directly or it would be the one state undo could never reach.
  const undone = applyUndo(room);
  eq('back to active', room.status, 'active');
  eq('one pick shorter', room.picks.length, want - 1);
  eq('paused, so autopick cannot instantly re-take it', room.paused, true);
  eq('and no deadline to lapse', room.deadline, null);

  // The freed player must be re-draftable, not still locked out.
  const stillTaken = room.picks.some((p) => p.playerId === undone.playerId);
  ok('the undone player is available again', !stillTaken);

  // Autopick must not fire while paused, which is the whole safety argument.
  room.deadline = Date.now() - 1;
  eq('no autopick while paused', runAutopickIfExpired(room, players, byId), null);
}

// ---------- who may administer ----------

console.log('\nnobody owns the lobby');
{
  const room = mkRoom(3);
  room.status = 'lobby';
  room.commissionerId = null;
  const d2 = room.drafters[1];
  ok('any drafter can act in a lobby', canAdminister(room, d2));
  ok('a non-drafter still cannot', !canAdminister(room, null));

  room.status = 'active';
  room.commissionerId = 'd1';
  ok('once running, only the commissioner', !canAdminister(room, d2));
  ok('the commissioner can', canAdminister(room, room.drafters[0]));
}

console.log('\nwatching survives a seat the room no longer has');
{
  const ids = ['d1', 'd2'];

  const seated = resolveViewer('d1', null, ids);
  eq('a seated drafter sees their own board',
    [seated.known, seated.watching, seated.viewId], [true, false, 'd1']);

  const watcher = resolveViewer(null, 'd2', ids);
  eq('a watcher mirrors the team they picked',
    [watcher.known, watcher.watching, watcher.viewId], [false, true, 'd2']);

  // The regression: watching was gated on having no identity at all, so a
  // seat cleared by a reset left the Watch buttons doing nothing whatsoever.
  const stale = resolveViewer('cleared-by-a-reset', 'd2', ids);
  eq('a seat this room no longer has does not block watching',
    [stale.known, stale.watching, stale.viewId], [false, true, 'd2']);

  eq('a real seat still wins over a watch', resolveViewer('d1', 'd2', ids).viewId, 'd1');

  const nothing = resolveViewer('gone', 'also-gone', ids);
  eq('and with neither, there is nothing to show',
    [nothing.known, nothing.watching, nothing.viewId], [false, false, null]);
}

console.log('\nsorting the board keeps blanks at the bottom');
{
  const has = { ...mkPlayer(1, 'WR', 5), proj: 120 };
  const more = { ...mkPlayer(2, 'RB', 2), proj: 200 };
  const blank = { ...mkPlayer(3, 'WR', 400), proj: null };

  // The regression: a missing value stood in as Infinity, which reads right
  // ascending and exactly backwards descending - and Proj sorts descending by
  // default, so the column opened on a screenful of dashes.
  ok('descending puts a projection above a blank', comparePlayers(has, blank, 'proj', false) < 0);
  ok('ascending does too', comparePlayers(has, blank, 'proj', true) < 0);
  ok('and it holds the other way round', comparePlayers(blank, has, 'proj', false) > 0);

  ok('descending is still biggest first', comparePlayers(more, has, 'proj', false) < 0);
  ok('ascending is still smallest first', comparePlayers(has, more, 'proj', true) < 0);
  eq('two blanks fall back to rank', comparePlayers(blank, { ...blank, id: 4, espnRank: 1 }, 'proj', false) > 0, true);

  ok('names still sort alphabetically',
    comparePlayers({ ...has, name: 'Aaron' }, { ...more, name: 'Zack' }, 'name', true) < 0);
}

console.log('\na finished draft saves itself once');
{
  const room = mkRoom(2);
  ok('an empty room has nothing to save', !needsSaving({ picks: [], archive: undefined }));

  applyPick(room, 'd1', pickIdFor(room, 'RB'), byId, false);
  ok('picks with no saved copy need saving', needsSaving(room));

  room.archive = { id: 'abc123', label: '2026 season', picks: room.picks.length };
  ok('and once saved, every later poll leaves it alone', !needsSaving(room));

  // Undo and re-pick: same count, different picks - but the room is written
  // again on the way back through complete, under the same id.
  applyPick(room, 'd2', pickIdFor(room, 'WR'), byId, false);
  ok('a further pick makes the saved copy stale again', needsSaving(room));
}

console.log('\nanyone can close out a finished draft');
{
  const room = mkRoom(3);
  room.status = 'complete';
  let allowed = true;
  try {
    requireResetter(room, null, true);
  } catch {
    allowed = false;
  }
  ok('a visitor with no seat can clear a finished draft', allowed);
  throws('but cannot just wipe its picks', () => requireResetter(room, null, false),
    /Unknown drafter/);
  throws('nor can a seated non-commissioner', () => requireResetter(room, room.drafters[1], false),
    /commissioner/);

  room.status = 'active';
  throws('a running draft still needs the commissioner',
    () => requireResetter(room, room.drafters[1], true), /commissioner/);
  throws('and a visitor cannot touch it', () => requireResetter(room, null, true),
    /Unknown drafter/);
}

console.log('\nidle commissioner can be replaced');
{
  const room = mkRoom(3);
  const now = Date.now();
  room.drafters[0].lastSeenAt = now;
  ok('a present commissioner is not stale', !commissionerIsStale(room, now));

  room.drafters[0].lastSeenAt = now - COMMISSIONER_IDLE_MS - 1000;
  ok('a silent commissioner is stale', commissionerIsStale(room, now));

  room.commissionerId = 'gone';
  ok('a vanished commissioner is stale', commissionerIsStale(room, now));

  room.status = 'lobby';
  ok('a lobby is never stale - it has no commissioner', !commissionerIsStale(room, now));
}

console.log('\nthe 30-second undo on start');
{
  const room = mkRoom(2);
  const now = Date.now();
  room.startsAt = now + START_DELAY_SECONDS * 1000;
  ok('inside the grace, start is reversible', inStartGrace(room, now));
  ok('after it, it is not', !inStartGrace(room, now + START_DELAY_SECONDS * 1000 + 1));

  // The grace is only meaningful because no pick can exist inside it.
  throws('and no pick can land during the grace',
    () => applyPick(room, 'd1', pickIdFor(room, 'RB'), byId, false),
    /starts in/);

  room.status = 'lobby';
  ok('a lobby is not in a start grace', !inStartGrace(room, now));
}

// ---------- archives ----------

console.log('\narchive snapshots the players it needs');
{
  const room = mkRoom(3);
  room.test = true;
  applyPick(room, 'd1', pickIdFor(room, 'RB'), byId, false);
  applyPick(room, 'd2', pickIdFor(room, 'WR'), byId, false);

  const draft = buildArchive(room, byId, '2026 season', 'abc123');
  eq('label carried through', draft.label, '2026 season');
  eq('test flag carried through', draft.test, true);
  eq('every pick kept', draft.picks.length, 2);
  eq('only drafted players snapshotted', draft.players.length, 2);

  // This is the whole point: next season the live pool is reissued, so an
  // archive of bare ids would export as a column of blanks.
  const snapshot = new Map(draft.players.map((p) => [p.id, p]));
  ok('every pick resolves from the snapshot alone',
    draft.picks.every((p) => snapshot.has(p.playerId)));

  // A token must never be able to leak out of a past draft.
  const raw = JSON.stringify(draft);
  ok('no drafter tokens in the archive', !raw.includes('t1') && !raw.includes('"token"'));
  eq('drafters kept, sorted by slot', draft.drafters.map((d) => d.slot), [1, 2, 3]);

  const untested = buildArchive(mkRoom(2), byId, 'real', 'def456');
  eq('a room with no test flag archives as not-test', untested.test, false);
}

console.log('\narchive survives the pool moving on');
{
  // The regression this exists for: getPlayers() returns ESPN FREE AGENTS
  // only, so a player vanishes from the pool the moment ESPN drafts them.
  // Archiving off the live pool therefore recovers almost nothing - measured
  // against a real 27-pick room, it recovered 1 player out of 27.
  const room = mkRoom(3);
  applyPick(room, 'd1', pickIdFor(room, 'RB'), byId, false);
  applyPick(room, 'd2', pickIdFor(room, 'WR'), byId, false);

  eq('the snapshot was taken at pick time', Object.keys(room.playerSnapshot ?? {}).length, 2);

  // Everyone drafted has since been taken in the real ESPN league.
  const emptyPool = new Map<number, Player>();
  const draft = buildArchive(room, emptyPool, 'last season', 'old001');

  eq('archives every player anyway', draft.players.length, 2);
  const snapshot = new Map(draft.players.map((p) => [p.id, p]));
  ok('and every pick still resolves', draft.picks.every((p) => snapshot.has(p.playerId)));
  ok('with real names, not blanks', draft.players.every((p) => !!p.name && !!p.pos));
}

console.log('\nthe snapshot never reaches a browser');
{
  const room = mkRoom(2);
  applyPick(room, 'd1', pickIdFor(room, 'RB'), byId, false);
  ok('the room holds it', !!room.playerSnapshot);
  // Every browser already has the full pool from /api/players, so shipping a
  // second copy on a 2s poll would cost bandwidth for nothing.
  ok('but toPublicRoom strips it',
    !('playerSnapshot' in (toPublicRoom(room) as unknown as Record<string, unknown>)));
}

console.log('\ndrafted players outlive the free-agent pool');
{
  const room = mkRoom(1);
  const me = 'd1';
  applyPick(room, me, pickIdFor(room, 'QB'), byId, false);
  applyPick(room, me, pickIdFor(room, 'RB'), byId, false);
  applyPick(room, me, pickIdFor(room, 'RB'), byId, false);

  // The real league picks every one of them up in free agency, so ESPN's
  // pool no longer lists them.
  const taken = new Set(room.picks.map((p) => p.playerId));
  const shrunk = players.filter((p) => !taken.has(p.id));
  const bare = new Map(shrunk.map((p) => [p.id, p]));
  eq('the live pool alone loses their roster slots', countRoster(room.picks, me, bare).RB, 0);

  const resolved = withDrafted(room, shrunk);
  const full = new Map(resolved.map((p) => [p.id, p]));
  ok('every pick still resolves to a name',
    room.picks.every((p) => !!full.get(p.playerId)?.name));
  eq('roster counts still see them', countRoster(room.picks, me, full).RB, 2);
  throws('so a third RB is still blocked',
    () => applyPick(room, me, pickIdFor(room, 'RB'), full, false),
    /RB slots are already full/i);

  room.deadline = Date.now() - 1;
  const auto = runAutopickIfExpired(room, resolved, full);
  const chosen = full.get(auto!.playerId)!;
  ok(`and autopick fills an open slot (took a ${chosen.pos})`,
    chosen.pos !== 'RB' && chosen.pos !== 'QB');

  const qbId = room.picks[0].playerId;
  const moved = [...shrunk, { ...byId.get(qbId)!, proTeam: 'NEW' }];
  eq('the pick-time row wins over a changed live one',
    withDrafted(room, moved).find((p) => p.id === qbId)?.proTeam, 'XX');

  // An undone pick leaves its snapshot row behind; it must not reappear.
  room.playerSnapshot!['999999'] = mkPlayer(999999, 'QB', 1);
  ok('a snapshot row with no pick is not put back in the pool',
    !withDrafted(room, shrunk).some((p) => p.id === 999999));

  ok('a room with no picks gets the pool untouched',
    withDrafted(mkRoom(2), players) === players);
}

console.log('\nautopick only needs the pool once a clock lapses');
{
  const room = mkRoom(2);
  ok('not while the clock runs', !autopickDue(room));
  room.deadline = Date.now() - 1;
  ok('due once it lapses', autopickDue(room));
  room.paused = true;
  ok('never while paused', !autopickDue(room));
  room.paused = false;
  room.startsAt = Date.now() + 10_000;
  ok('never inside the opening grace', !autopickDue(room));
}

// ---------- draft year ----------

console.log('\ndraft year');
{
  const in2026 = new Date(2026, 8, 10);
  const in2027 = new Date(2027, 8, 10);

  const lobby = emptyRoom();
  eq('an untouched lobby drafts this calendar year', seasonOf(lobby, in2026), 2026);
  eq('and next year, next year - no config change', seasonOf(lobby, in2027), 2027);

  lobby.season = 2025;
  lobby.seasonChosenIn = 2026;
  eq('a lobby choice holds for the year it was made in', seasonOf(lobby, in2026), 2025);
  eq('and expires once that year is over', seasonOf(lobby, in2027), 2027);

  const running = mkRoom(2);
  running.season = 2026;
  running.seasonChosenIn = 2026;
  eq('a started draft keeps its season into the new year', seasonOf(running, in2027), 2026);
  running.status = 'complete';
  eq('and so do its finished results', seasonOf(running, in2027), 2026);

  // The room live when this shipped: finished, and never given a season.
  const legacy = mkRoom(2);
  legacy.status = 'complete';
  legacy.startedAt = new Date(2026, 8, 2).getTime();
  eq('a draft started before seasons were pinned keeps its start year',
    seasonOf(legacy, in2027), 2026);

  eq('browsers always get a resolved season',
    typeof toPublicRoom(emptyRoom()).season, 'number');

  eq('a year in range parses', parseSeason('2027', in2026), 2027);
  eq('two years ahead does not', parseSeason(2028, in2026), null);
  eq('nor anything before ESPN v3', parseSeason(MIN_SEASON - 1, in2026), null);
  eq('nor a fraction', parseSeason(2026.5, in2026), null);
  eq('nor an empty box', parseSeason('', in2026), null);
}

console.log('\nsaved drafts from before the stat fields lost their years');
{
  const room = mkRoom(2);
  room.season = 2026;
  applyPick(room, 'd1', pickIdFor(room, 'RB'), byId, false);

  // Exactly what an archive or snapshot written before the rename holds.
  const id = String(room.picks[0].playerId);
  const { proj, prevActual, ...rest } = room.playerSnapshot![id];
  room.playerSnapshot![id] = { ...rest, proj2026: 212.4, actual2025: 180 } as unknown as Player;

  const draft = buildArchive(room, new Map(), 'old', 'leg001');
  eq('the old projection name is read', draft.players[0].proj, 212.4);
  eq('the old actual name is read', draft.players[0].prevActual, 180);
  ok('and the old names are not carried forward',
    !('proj2026' in draft.players[0]) && !('actual2025' in draft.players[0]));
  eq('a current row passes through untouched', readPlayer(mkPlayer(1, 'QB', 1)).proj, 100);

  eq('an archive records its season', draft.season, 2026);
  eq('one saved before seasons existed dates from its start',
    archiveSeason({ startedAt: new Date(2026, 8, 2).getTime(), at: Date.now() }), 2026);
}

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
