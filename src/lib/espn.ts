import type { Player, Pos } from './types';

/**
 * The league id carries over when ESPN renews a league for a new season, so it
 * is the one thing that can live in env for good. The season does not: it is
 * chosen per room, and every function here takes it as an argument.
 */
const LEAGUE_ID = process.env.ESPN_LEAGUE_ID ?? '1005162176';
const HOST = 'https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl';

const leagueUrl = (season: number) =>
  `${HOST}/seasons/${season}/segments/0/leagues/${LEAGUE_ID}`;
const settingsUrl = (season: number) => `${leagueUrl(season)}?view=mSettings`;
const teamsUrl = (season: number) => `${HOST}/seasons/${season}?view=proTeamSchedules_wl`;

/** ESPN defaultPositionId -> our position. Anything else (D/ST etc) is dropped. */
const POS_MAP: Record<number, Pos> = { 1: 'QB', 2: 'RB', 3: 'WR', 4: 'TE', 5: 'K' };

/** How many free agents to pull. Deep drafts thin the pool, and a low cap can
 *  drop an entire position off the bottom of the rank sort - 1200 returns
 *  everything ESPN has available for every league tested. */
const POOL_LIMIT = 1200;

const CACHE_MS = 15 * 60 * 1000;

type TeamInfo = { abbrev: string; bye: number | null };
type Cached<T> = { at: number; data: T };

/** ESPN publishes several rank sets; using the wrong one mis-sorts the board. */
type RankType = 'PPR' | 'STANDARD';

// Every cache is keyed by season. Two seasons must never share a pool: the
// lobby can switch years, and stale data from the wrong one would be worse
// than an error.
const rankCache = new Map<number, Cached<RankType>>();
const teamCache = new Map<number, Cached<Map<number, TeamInfo>>>();
const poolCache = new Map<number, Cached<Player[]>>();
const inflight = new Map<number, Promise<Player[]>>();

function fresh<T>(c: Cached<T> | undefined): c is Cached<T> {
  return !!c && Date.now() - c.at < CACHE_MS;
}

/**
 * Picking a draft year ESPN cannot serve is the likely failure now that the
 * year is typed into the lobby, so it gets a sentence rather than a status
 * code. 404: the season (or this league's copy of it) does not exist yet.
 * 401/403: the league is private that year, or did not exist then.
 */
function seasonError(status: number, season: number): Error {
  if (status === 404) {
    return new Error(
      `ESPN has no ${season} season for this league yet - it may not have been ` +
      `renewed. Pick another draft year.`
    );
  }
  if (status === 401 || status === 403) {
    return new Error(
      `ESPN will not share this league's ${season} season - it is private that ` +
      `year, or the league did not exist yet. Pick another draft year.`
    );
  }
  return new Error(`ESPN returned ${status} for the ${season} season.`);
}

/**
 * Rank the board the way the source league actually scores. A PPR board in a
 * standard league (or vice versa) silently orders players wrong, and rank is
 * the default sort, so it matters more than it looks.
 */
async function fetchRankType(season: number): Promise<RankType> {
  const hit = rankCache.get(season);
  if (fresh(hit)) return hit.data;
  let value: RankType = 'PPR';
  try {
    const res = await fetch(settingsUrl(season), { cache: 'no-store' });
    if (res.ok) {
      const j = await res.json();
      const t = j?.settings?.scoringSettings?.playerRankType;
      if (t === 'STANDARD' || t === 'PPR') value = t;
    }
  } catch {
    // Fall back to PPR rather than failing the whole pool fetch.
  }
  rankCache.set(season, { at: Date.now(), data: value });
  return value;
}

async function fetchProTeams(season: number): Promise<Map<number, TeamInfo>> {
  const hit = teamCache.get(season);
  if (fresh(hit)) return hit.data;

  const res = await fetch(teamsUrl(season), { cache: 'no-store' });
  if (!res.ok) throw seasonError(res.status, season);
  const json = await res.json();

  const map = new Map<number, TeamInfo>();
  for (const t of json?.settings?.proTeams ?? []) {
    map.set(t.id, {
      abbrev: t.abbrev ? String(t.abbrev).toUpperCase() : 'FA',
      bye: typeof t.byeWeek === 'number' && t.byeWeek > 0 ? t.byeWeek : null,
    });
  }
  teamCache.set(season, { at: Date.now(), data: map });
  return map;
}

function statTotal(
  stats: any[],
  seasonId: number,
  statSourceId: number
): number | null {
  const row = (stats ?? []).find(
    (s) =>
      s.seasonId === seasonId &&
      s.statSourceId === statSourceId &&
      s.statSplitTypeId === 0
  );
  if (!row || typeof row.appliedTotal !== 'number') return null;
  return Math.round(row.appliedTotal * 10) / 10;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

async function fetchPool(season: number): Promise<Player[]> {
  const [teams, rankType] = await Promise.all([fetchProTeams(season), fetchRankType(season)]);

  const filter = {
    players: {
      filterStatus: { value: ['FREEAGENT', 'WAIVERS'] },
      limit: POOL_LIMIT,
      offset: 0,
      sortDraftRanks: { sortPriority: 100, sortAsc: true, value: rankType },
    },
  };

  const res = await fetch(`${leagueUrl(season)}?view=kona_player_info`, {
    headers: { 'x-fantasy-filter': JSON.stringify(filter) },
    cache: 'no-store',
  });
  if (!res.ok) throw seasonError(res.status, season);
  const json = await res.json();

  const out: Player[] = [];
  for (const entry of json?.players ?? []) {
    const p = entry?.player;
    if (!p) continue;

    const pos = POS_MAP[p.defaultPositionId];
    if (!pos) continue; // drops D/ST and anything without a roster slot

    const team = teams.get(p.proTeamId);
    const own = p.ownership ?? {};
    // Same rank set we sorted by, so the number matches the ordering.
    const rank = p.draftRanksByRankType?.[rankType]?.rank
      ?? p.draftRanksByRankType?.PPR?.rank;

    out.push({
      id: p.id,
      name: p.fullName ?? `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim(),
      pos,
      proTeam: team?.abbrev ?? 'FA',
      bye: team?.bye ?? null,
      espnRank: num(rank),
      adp: num(own.averageDraftPosition),
      auctionValue: num(own.auctionValueAverage),
      proj: statTotal(p.stats, season, 1),
      prevActual: statTotal(p.stats, season - 1, 0),
      injuryStatus: p.injuryStatus ?? null,
      percentOwned: num(own.percentOwned),
    });
  }

  // Unranked players sort to the bottom rather than the top.
  out.sort((a, b) => (a.espnRank ?? 99999) - (b.espnRank ?? 99999));
  return out;
}

/** Cached, de-duplicated fetch of one season's undrafted pool. */
export async function getPlayers(season: number, force = false): Promise<Player[]> {
  const hit = poolCache.get(season);
  if (!force && fresh(hit)) return hit.data;

  let run = inflight.get(season);
  if (!run) {
    run = fetchPool(season)
      .then((data) => {
        poolCache.set(season, { at: Date.now(), data });
        return data;
      })
      .finally(() => {
        inflight.delete(season);
      });
    inflight.set(season, run);
  }

  try {
    return await run;
  } catch (err) {
    // Serve stale data rather than breaking a live draft on a blip from ESPN -
    // but only this season's. Another year's pool is not a fallback.
    const stale = poolCache.get(season);
    if (stale) return stale.data;
    throw err;
  }
}

export async function getRankType(season: number): Promise<RankType> {
  return fetchRankType(season);
}

export const espnConfig = { leagueId: LEAGUE_ID, poolLimit: POOL_LIMIT };
