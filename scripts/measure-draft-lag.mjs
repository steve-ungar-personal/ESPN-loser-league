/**
 * Measures how long after a draft completes before ESPN's public API reflects
 * it. Finds public leagues with a recent `draftDetail.completeDate`, then checks
 * whether their free-agent pool has already shrunk.
 *
 * A league that completed N minutes ago AND already excludes its drafted
 * players bounds the publication lag at under N minutes.
 *
 * Usage: node scripts/measure-draft-lag.mjs [season] [sampleSize]
 */
const SEASON = Number(process.argv[2] ?? new Date().getFullYear());
const SAMPLE = Number(process.argv[3] ?? 500);
const HOST = 'https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl';
const POS = { 1: 'QB', 2: 'RB', 3: 'WR', 4: 'TE', 5: 'K' };
const CONCURRENCY = 8;

async function draftInfo(id) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const res = await fetch(
      `${HOST}/seasons/${SEASON}/segments/0/leagues/${id}?view=mDraftDetail`,
      { signal: ctl.signal }
    );
    if (res.status !== 200) return null;
    const j = await res.json();
    const dd = j?.draftDetail;
    if (!dd?.completeDate) return null;
    const picks = (dd.picks ?? []).filter((p) => p.playerId > 0);
    if (!picks.length) return null;
    return {
      id,
      completeDate: dd.completeDate,
      ageMin: Math.round((Date.now() - dd.completeDate) / 60000),
      picks,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/** Are this league's drafted players actually gone from the free-agent pool? */
async function poolReflectsDraft(league) {
  const filter = {
    players: {
      filterStatus: { value: ['FREEAGENT', 'WAIVERS'] },
      limit: 1500,
      offset: 0,
      sortDraftRanks: { sortPriority: 100, sortAsc: true, value: 'STANDARD' },
    },
  };
  const res = await fetch(
    `${HOST}/seasons/${SEASON}/segments/0/leagues/${league.id}?view=kona_player_info`,
    { headers: { 'x-fantasy-filter': JSON.stringify(filter) } }
  );
  if (!res.ok) return null;
  const j = await res.json();
  const rows = (j.players ?? []).filter((e) => POS[e.player.defaultPositionId]);
  const freeIds = new Set(rows.map((e) => e.player.id));
  // Ignore players dropped after the draft - they are legitimately free again.
  const stillFree = league.picks.filter((p) => freeIds.has(p.playerId)).length;
  return { poolSize: rows.length, drafted: league.picks.length, stillFree };
}

const ids = [];
for (const [lo, hi] of [[1, 2000], [10_000, 60_000], [100_000, 400_000]]) {
  for (let n = 0; n < Math.ceil(SAMPLE / 3); n++) {
    ids.push(lo + Math.floor(Math.random() * (hi - lo)));
  }
}

console.log(`probing ${ids.length} leagues for recent draft completions...\n`);

const found = [];
let i = 0;
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (i < ids.length) {
      const info = await draftInfo(ids[i++]);
      if (info) found.push(info);
    }
  })
);

found.sort((a, b) => a.ageMin - b.ageMin);
console.log(`${found.length} completed drafts found\n`);

const recent = found.slice(0, 8);
for (const lg of recent) {
  const chk = await poolReflectsDraft(lg);
  if (!chk) continue;
  const reflected = chk.stillFree <= 3; // allow for post-draft drops
  console.log(
    `league ${String(lg.id).padEnd(8)} completed ${String(lg.ageMin).padStart(5)} min ago | ` +
    `${String(chk.drafted).padStart(3)} picks | pool ${String(chk.poolSize).padStart(4)} | ` +
    `drafted-still-free ${chk.stillFree} -> ${reflected ? 'PUBLISHED' : 'NOT YET'}`
  );
}

const freshest = recent[0];
if (freshest) {
  console.log(`\nfreshest completion seen: ${freshest.ageMin} min ago`);
  console.log('If that one shows PUBLISHED, the lag is under that many minutes.');
}
