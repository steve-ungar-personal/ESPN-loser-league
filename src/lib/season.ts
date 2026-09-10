import type { Room } from './types';

/**
 * The ESPN season a room drafts from.
 *
 * This used to be an env var, which meant every new year needed a config
 * change and a redeploy before anyone could draft. Now it lives on the room:
 * the lobby sets it, and when nobody has, it is simply this calendar year.
 */

/** The oldest season ESPN's v3 API serves. */
export const MIN_SEASON = 2018;

export function currentYear(now = new Date()): number {
  return now.getFullYear();
}

/** Next season opens on ESPN before January, so one year ahead is allowed. */
export function maxSeason(now = new Date()): number {
  return currentYear(now) + 1;
}

/**
 * A running or finished draft keeps the season it started with, whatever the
 * calendar says. In the lobby a choice only lasts the calendar year it was made
 * in - so next year's lobby opens on next year with nobody touching anything,
 * even though the room itself is the same record as last year's.
 */
export function seasonOf(
  room: Pick<Room, 'status' | 'season' | 'seasonChosenIn' | 'startedAt'>,
  now = new Date()
): number {
  const year = currentYear(now);
  if (room.status !== 'lobby') {
    if (room.season !== undefined) return room.season;
    // Started before seasons were pinned: it was drafted the year it began,
    // and must not relabel itself when the calendar turns over.
    if (room.startedAt !== null) return new Date(room.startedAt).getFullYear();
    return year;
  }
  if (room.season === undefined) return year;
  return room.seasonChosenIn === year ? room.season : year;
}

/** A whole year inside what ESPN can serve, or null. */
export function parseSeason(v: unknown, now = new Date()): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < MIN_SEASON || n > maxSeason(now)) return null;
  return n;
}

export function seasonRangeMessage(now = new Date()): string {
  return `Draft year must be between ${MIN_SEASON} and ${maxSeason(now)}.`;
}
