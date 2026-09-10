/**
 * Watches an ESPN league until its draft completes, then measures how long
 * after completion the public API actually reflects it.
 *
 * Reports two separate moments:
 *   1. completeDate appears / drafted flips true
 *   2. the free-agent pool actually shrinks
 * The gap between them is the publication lag.
 *
 * Usage: node scripts/watch-draft-complete.mjs [leagueId] [maxMinutes]
 */
const LEAGUE = process.argv[2] ?? '84508';
const MAX_MIN = Number(process.argv[3] ?? 240);
const SEASON = new Date().getFullYear();
const HOST = 'https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl';
const POS = { 1: 'QB', 2: 'RB', 3: 'WR', 4: 'TE', 5: 'K' };
const EVERY_MS = 60_000;

const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

async function snapshot() {
  const d = await (
    await fetch(`${HOST}/seasons/${SEASON}/segments/0/leagues/${LEAGUE}?view=mDraftDetail&view=mRoster`)
  ).json();
  const dd = d?.draftDetail ?? {};
  const picks = (dd.picks ?? []).filter((p) => p.playerId > 0);
  let rostered = 0;
  for (const t of d?.teams ?? []) rostered += (t.roster?.entries ?? []).length;

  const filter = {
    players: {
      filterStatus: { value: ['FREEAGENT', 'WAIVERS'] },
      limit: 1500,
      offset: 0,
      sortDraftRanks: { sortPriority: 100, sortAsc: true, value: 'STANDARD' },
    },
  };
  const j = await (
    await fetch(`${HOST}/seasons/${SEASON}/segments/0/leagues/${LEAGUE}?view=kona_player_info`, {
      headers: { 'x-fantasy-filter': JSON.stringify(filter) },
    })
  ).json();
  const pool = (j.players ?? []).filter((e) => POS[e.player.defaultPositionId]).length;

  return {
    drafted: !!dd.drafted,
    inProgress: !!dd.inProgress,
    completeDate: dd.completeDate ?? null,
    picks: picks.length,
    rostered,
    pool,
  };
}

const first = await snapshot();
const basePool = first.pool;
console.log(`${stamp()}  watching league ${LEAGUE}`);
console.log(
  `${stamp()}  start: drafted=${first.drafted} inProgress=${first.inProgress} ` +
  `picks=${first.picks} rostered=${first.rostered} pool=${first.pool}`
);

let completeSeenAt = null;
let poolMovedAt = null;
const deadline = Date.now() + MAX_MIN * 60_000;

while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, EVERY_MS));
  let s;
  try {
    s = await snapshot();
  } catch (e) {
    console.log(`${stamp()}  fetch error, retrying: ${e.message}`);
    continue;
  }

  if (!completeSeenAt && (s.drafted || s.completeDate)) {
    completeSeenAt = Date.now();
    console.log(
      `${stamp()}  *** DRAFT MARKED COMPLETE *** drafted=${s.drafted} ` +
      `completeDate=${s.completeDate ? new Date(s.completeDate).toISOString() : 'null'} ` +
      `picks=${s.picks} rostered=${s.rostered} pool=${s.pool}`
    );
  }

  if (!poolMovedAt && s.pool < basePool - 50) {
    poolMovedAt = Date.now();
    console.log(`${stamp()}  *** POOL DROPPED *** ${basePool} -> ${s.pool}`);
  }

  if (completeSeenAt && poolMovedAt) break;

  if (s.picks !== first.picks || s.rostered !== first.rostered || s.pool !== first.pool) {
    console.log(
      `${stamp()}  change: picks=${s.picks} rostered=${s.rostered} pool=${s.pool}`
    );
  }
}

console.log('');
if (completeSeenAt && poolMovedAt) {
  const lagSec = Math.round((poolMovedAt - completeSeenAt) / 1000);
  console.log(`RESULT: pool reflected the draft ${lagSec}s after it was marked complete.`);
  console.log(lagSec <= 60 ? 'Effectively immediate (within one poll).' : `About ${Math.round(lagSec / 60)} minute(s).`);
} else if (completeSeenAt) {
  console.log('RESULT: draft marked complete, but the pool had not dropped before the watch ended.');
} else {
  console.log(`RESULT: draft still not complete after ${MAX_MIN} minutes.`);
}
