import type { Player } from './types';

/** The columns the board can be sorted by. */
export type SortKey =
  | 'espnRank' | 'name' | 'pos' | 'proTeam' | 'bye'
  | 'adp' | 'proj' | 'prevActual' | 'percentOwned';

/** Ranks read best smallest-first; points read best largest-first. */
export const ASC_BY_DEFAULT = new Set<SortKey>([
  'espnRank', 'adp', 'name', 'pos', 'proTeam', 'bye',
]);

function byRank(a: Player, b: Player): number {
  return (a.espnRank ?? 99999) - (b.espnRank ?? 99999);
}

/**
 * Orders the board by one column.
 *
 * Players missing the value sort last in BOTH directions. Standing a missing
 * number in as Infinity reads correctly ascending and is exactly backwards
 * descending - which is why sorting by Proj, which defaults to descending,
 * opened on a screenful of dashes.
 */
export function comparePlayers(a: Player, b: Player, key: SortKey, asc: boolean): number {
  const av = a[key];
  const bv = b[key];
  const dir = asc ? 1 : -1;

  if (typeof av === 'string' || typeof bv === 'string') {
    return String(av ?? '').localeCompare(String(bv ?? '')) * dir;
  }
  if (av === null || bv === null) {
    if (av === bv) return byRank(a, b);
    return av === null ? 1 : -1;
  }
  if (av === bv) return byRank(a, b);
  return (av < bv ? -1 : 1) * dir;
}
