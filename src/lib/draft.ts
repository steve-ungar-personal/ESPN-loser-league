import {
  readPlayer,
  type Player, type Pick, type Room, type PublicRoom, type Drafter, type ArchivedDraft,
} from './types';
import { countRoster, hasRoomFor, ROSTER_SIZE, COMMISSIONER_IDLE_MS } from './roster';
import { slotOnClock, totalPicks, roundOf, pickInRound } from './snake';
import { seasonOf } from './season';

export class DraftError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export function drafterByToken(room: Room, token: string | null): Drafter | null {
  if (!token) return null;
  return room.drafters.find((d) => d.token === token) ?? null;
}

export function onClockSlot(room: Room): number | null {
  if (room.status !== 'active') return null;
  const n = room.drafters.length;
  if (room.picks.length >= totalPicks(n)) return null;
  return slotOnClock(room.picks.length, n);
}

export function onClockDrafter(room: Room): Drafter | null {
  const slot = onClockSlot(room);
  if (slot === null) return null;
  return room.drafters.find((d) => d.slot === slot) ?? null;
}

/**
 * Who may act as commissioner right now.
 *
 * A lobby has no commissioner at all: there are no picks to protect, and
 * gating an empty room is exactly what left a real draft unstartable on
 * 2026-09-02. Once the draft is running the role is real and belongs to
 * whoever pressed Start.
 */
export function canAdminister(room: Room, drafter: Drafter | null): boolean {
  if (!drafter) return false;
  if (room.status === 'lobby') return true;
  return room.commissionerId === drafter.id;
}

export function requireAdmin(room: Room, drafter: Drafter | null, action: string): Drafter {
  if (!drafter) throw new DraftError('Unknown drafter.', 403);
  if (!canAdminister(room, drafter)) {
    throw new DraftError(`Only the commissioner can ${action}.`, 403);
  }
  return drafter;
}

/**
 * Who may reset. The admin rule, except that a FINISHED draft can be closed
 * out by anybody - seated or not - with a full reset.
 *
 * Otherwise a finished room could only move on from the one browser still
 * holding the commissioner's seat; lose that browser and next year's lobby
 * could never open. Nothing is at risk: reset archives the draft before
 * clearing it, and a draft that is still running stays commissioner-only.
 */
export function requireResetter(
  room: Room,
  drafter: Drafter | null,
  clearDrafters: boolean
): void {
  if (clearDrafters && room.status === 'complete') return;
  requireAdmin(room, drafter, 'reset the draft');
}

/**
 * True when the commissioner has gone quiet long enough for anyone to claim
 * the role. A vacant seat is claimable immediately - there is nobody to wait
 * for.
 */
export function commissionerIsStale(room: Room, now = Date.now()): boolean {
  if (room.status === 'lobby') return false;
  const boss = room.drafters.find((d) => d.id === room.commissionerId);
  if (!boss) return true;
  return now - (boss.lastSeenAt ?? 0) > COMMISSIONER_IDLE_MS;
}

/** Inside the opening grace, the draft is live but provably has no picks. */
export function inStartGrace(room: Room, now = Date.now()): boolean {
  return room.status === 'active' && room.startsAt !== null && now < room.startsAt;
}

export function toPublicRoom(room: Room): PublicRoom {
  const n = room.drafters.length;
  const slot = onClockSlot(room);
  const onClock = onClockDrafter(room);
  // Note: playerSnapshot is deliberately absent. Every browser already has the
  // full pool from /api/players, so shipping a second copy on every 2s poll
  // would cost bandwidth for nothing.
  return {
    status: room.status,
    paused: room.paused,
    startsAt: room.startsAt,
    pickSeconds: room.pickSeconds,
    deadline: room.deadline,
    commissionerId: room.commissionerId,
    drafters: room.drafters
      .map(({ token, ...rest }) => rest)
      .sort((a, b) => a.slot - b.slot),
    picks: room.picks,
    createdAt: room.createdAt,
    startedAt: room.startedAt,
    onClockSlot: slot,
    onClockDrafterId: onClock?.id ?? null,
    currentRound: roundOf(room.picks.length, n),
    currentPickInRound: pickInRound(room.picks.length, n),
    totalPicks: totalPicks(n),
    serverNow: Date.now(),
    test: room.test,
    season: seasonOf(room),
    archive: room.archive,
  };
}

/**
 * Records a pick after checking every rule. Throws DraftError on any
 * violation, so a forged request cannot jump the turn order or double-draft.
 */
export function applyPick(
  room: Room,
  drafterId: string,
  playerId: number,
  byId: Map<number, Player>,
  auto: boolean
): Pick {
  if (room.status !== 'active') {
    throw new DraftError('Draft is not running.');
  }
  if (room.paused) {
    throw new DraftError('The draft is paused.');
  }
  if (room.startsAt !== null && Date.now() < room.startsAt) {
    const secs = Math.ceil((room.startsAt - Date.now()) / 1000);
    throw new DraftError(`The draft starts in ${secs}s.`);
  }

  const n = room.drafters.length;
  const index = room.picks.length;
  if (index >= totalPicks(n)) {
    throw new DraftError('Draft is already complete.');
  }

  const expectedSlot = slotOnClock(index, n);
  const drafter = room.drafters.find((d) => d.id === drafterId);
  if (!drafter) throw new DraftError('Unknown drafter.', 403);
  if (drafter.slot !== expectedSlot) {
    throw new DraftError('It is not your turn.', 409);
  }

  if (room.picks.some((p) => p.playerId === playerId)) {
    throw new DraftError('That player is already drafted.', 409);
  }

  const player = byId.get(playerId);
  if (!player) throw new DraftError('Player is not in the available pool.');

  const counts = countRoster(room.picks, drafterId, byId);
  if (!hasRoomFor(player.pos, counts)) {
    throw new DraftError(`Your ${player.pos} slots are already full.`);
  }

  const pick: Pick = {
    overall: index + 1,
    round: roundOf(index, n),
    slot: expectedSlot,
    drafterId,
    playerId,
    auto,
    at: Date.now(),
  };
  room.picks.push(pick);

  // Freeze the player NOW. The pool is ESPN free agents only, so this row is
  // gone the moment ESPN drafts them - and an archive taken later would have
  // nothing left to resolve. This is the only moment it is guaranteed present.
  if (!room.playerSnapshot) room.playerSnapshot = {};
  room.playerSnapshot[String(playerId)] = player;

  if (room.picks.length >= totalPicks(n)) {
    room.status = 'complete';
    room.deadline = null;
  } else {
    room.deadline = Date.now() + room.pickSeconds * 1000;
  }
  return pick;
}

/**
 * The pool to resolve this room's picks against: the live ESPN pool plus
 * every drafted player as captured at pick time.
 *
 * getPlayers() is ESPN free agents only, and the players this league drafts
 * are free agents in the real league too - so they are picked up there, and
 * drop out of the pool, from the moment the draft is over. Resolving picks
 * against the live pool alone then turns them into blank names, and worse,
 * countRoster skips anything it cannot find, so a drafter whose player got
 * picked up would have an open slot again.
 *
 * Only players actually on a pick are added: a snapshot row whose pick was
 * undone must not come back as available. Where both exist the pick-time row
 * wins, matching buildArchive. Drafted rows go last, so the pool keeps its
 * rank order.
 */
export function withDrafted(room: Room, pool: Player[]): Player[] {
  const drafted = new Map<number, Player>();
  for (const p of room.picks) {
    const row = room.playerSnapshot?.[String(p.playerId)];
    if (row) drafted.set(p.playerId, readPlayer(row));
  }
  if (drafted.size === 0) return pool;
  return [...pool.filter((p) => !drafted.has(p.id)), ...drafted.values()];
}

/** Best available player who fits an open slot for the drafter on the clock. */
export function bestAvailableFor(
  room: Room,
  drafterId: string,
  players: Player[],
  byId: Map<number, Player>
): Player | null {
  const taken = new Set(room.picks.map((p) => p.playerId));
  const counts = countRoster(room.picks, drafterId, byId);
  for (const p of players) {
    if (taken.has(p.id)) continue;
    if (!hasRoomFor(p.pos, counts)) continue;
    return p; // players arrive pre-sorted by ESPN rank
  }
  return null;
}

/**
 * True when a clock has genuinely lapsed. Split out so a poll can tell whether
 * it needs the player pool at all before fetching one.
 */
export function autopickDue(room: Room, now = Date.now()): boolean {
  if (room.status !== 'active') return false;
  // A paused draft must never auto-draft for the person on the clock.
  if (room.paused) return false;
  // Nor may the opening grace period be auto-drafted through.
  if (room.startsAt !== null && now < room.startsAt) return false;
  return room.deadline !== null && now >= room.deadline;
}

/**
 * Makes the pick for whoever ran out of clock. Safe to call from any client
 * polling the state - it no-ops unless the deadline has genuinely passed.
 */
export function runAutopickIfExpired(
  room: Room,
  players: Player[],
  byId: Map<number, Player>
): Pick | null {
  if (!autopickDue(room)) return null;

  const drafter = onClockDrafter(room);
  if (!drafter) return null;

  const player = bestAvailableFor(room, drafter.id, players, byId);
  if (!player) return null;

  return applyPick(room, drafter.id, player.id, byId, true);
}

/**
 * Reverses the last pick. Paused-only, and that gate is what makes it safe:
 * /api/pause nulls the deadline, and runAutopickIfExpired only fires on an
 * ELAPSED deadline, so while paused no clock can re-take the undone player.
 * Unpause then hands whoever is now on the clock a fresh full timer, which is
 * exactly what undo wants and is already written.
 */
export function applyUndo(room: Room): Pick {
  if (room.status === 'lobby') {
    throw new DraftError('The draft has not started.');
  }
  // A finished draft cannot be paused at all (/api/pause requires 'active'),
  // so it would otherwise be the one state undo could never reach.
  if (room.status === 'active' && !room.paused) {
    throw new DraftError('Pause the draft before undoing a pick.');
  }
  const pick = room.picks.pop();
  if (!pick) throw new DraftError('There are no picks to undo.');

  // Re-opening a completed draft: back to active, and stay stopped. The clock
  // comes back on unpause, from the existing code.
  room.status = 'active';
  room.paused = true;
  room.deadline = null;
  return pick;
}

/**
 * Freezes a room into an archive.
 *
 * The player snapshot is the whole point. /api/export resolves picks through
 * the LIVE ESPN pool, so next season those ids mean something else or nothing
 * at all, and an archive of bare ids reads back as a list of blanks. Only
 * drafted players are kept: at most drafters * ROSTER_SIZE rows, ~13 KB.
 *
 * Tokens never make it in - they are stripped here the same way /api/export
 * strips them, so a token cannot leak out of a past draft.
 */
export function buildArchive(
  room: Room,
  byId: Map<number, Player>,
  label: string,
  id: string
): ArchivedDraft {
  const drafted: Player[] = [];
  const seen = new Set<number>();
  for (const p of room.picks) {
    if (seen.has(p.playerId)) continue;
    seen.add(p.playerId);
    // The pick-time snapshot first; the live pool only as a fallback for
    // rooms drafted before the snapshot existed. Relying on the live pool is
    // what makes an archive read back as a column of blanks.
    const player = room.playerSnapshot?.[String(p.playerId)] ?? byId.get(p.playerId);
    if (player) drafted.push(readPlayer(player));
  }

  return {
    id,
    label,
    at: Date.now(),
    test: room.test === true,
    season: seasonOf(room),
    status: room.status,
    pickSeconds: room.pickSeconds,
    startedAt: room.startedAt,
    drafters: room.drafters
      .map(({ token, ...rest }) => rest)
      .sort((a, b) => a.slot - b.slot),
    picks: room.picks,
    players: drafted,
  };
}

export { ROSTER_SIZE };
