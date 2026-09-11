export type Pos = 'QB' | 'RB' | 'WR' | 'TE' | 'K';
export type SlotKey = 'QB' | 'RB' | 'TEWR' | 'K';

export interface Player {
  id: number;
  name: string;
  pos: Pos;
  proTeam: string;
  bye: number | null;
  espnRank: number | null;
  adp: number | null;
  auctionValue: number | null;
  /** Projected points for the draft's season. */
  proj: number | null;
  /** Actual points in the season before it. */
  prevActual: number | null;
  injuryStatus: string | null;
  percentOwned: number | null;
}

/** How player rows were stored before the stat fields lost their years. */
type LegacyPlayer = Player & { proj2026?: number | null; actual2025?: number | null };

/**
 * Reads a stored player row of either vintage. Archives and pick snapshots
 * written before the rename carry proj2026 / actual2025, and a saved draft is
 * kept for good, so those names have to stay readable.
 */
export function readPlayer(row: Player): Player {
  const { proj2026, actual2025, ...rest } = row as LegacyPlayer;
  return {
    ...rest,
    proj: rest.proj ?? proj2026 ?? null,
    prevActual: rest.prevActual ?? actual2025 ?? null,
  };
}

export interface Drafter {
  id: string;
  name: string;
  slot: number;
  token: string;
  joinedAt: number;
  /**
   * Robot drafter, created only by test mode. Display and cleanup read this;
   * no pick path does. A robot is simply a drafter nobody clicks for, so the
   * ordinary autopick fills its roster when the ordinary clock lapses.
   */
  bot?: true;
  /**
   * Stamped on every /api/state poll. Drives the idle-commissioner takeover,
   * and costs nothing: that poll already runs an unconditional store.update().
   */
  lastSeenAt?: number;
}

export interface Pick {
  overall: number;
  round: number;
  slot: number;
  drafterId: string;
  playerId: number;
  auto: boolean;
  at: number;
}

export type RoomStatus = 'lobby' | 'active' | 'complete';

export interface Room {
  status: RoomStatus;
  /** Commissioner-held freeze. Status stays 'active'; the clock stops. */
  paused: boolean;
  /**
   * Grace period after Start so every browser can catch up before anyone is
   * on a running clock. Picks are refused until this passes. Null once the
   * draft is properly under way.
   */
  startsAt: number | null;
  pickSeconds: number;
  deadline: number | null;
  commissionerId: string | null;
  drafters: Drafter[];
  picks: Pick[];
  createdAt: number;
  startedAt: number | null;
  /**
   * Set server-side by a test-mode start, never by a client. Archives inherit
   * it, and it is the only thing that makes a saved draft deletable.
   */
  test?: boolean;
  /**
   * The ESPN season chosen in the lobby. Unset means "this calendar year" -
   * always read it through seasonOf(), which also expires a lobby choice once
   * the year it was made in is over. Pinned by Start.
   */
  season?: number;
  /** The calendar year `season` was chosen in. */
  seasonChosenIn?: number;
  /**
   * The saved draft this room has already been written to. A draft saves
   * itself the moment it finishes, and keeping the id here means a later
   * rename, or the reset that clears the board, updates that same saved draft
   * instead of leaving a second copy behind. `picks` is what it covered, so a
   * pick undone and retaken is noticed and rewritten.
   */
  archive?: { id: string; label: string; picks: number };
  /**
   * Every player as they were WHEN DRAFTED, keyed by id.
   *
   * This has to be captured at pick time, not at archive time. getPlayers()
   * returns only ESPN free agents, so a player drops out of the pool the
   * moment ESPN drafts them - and an archive written days later can then
   * resolve almost nothing. Measured against a real room: archiving a 27-pick
   * draft after the fact recovered 1 player out of 27.
   *
   * Stripped by toPublicRoom, so it never reaches a browser and the 2s poll
   * response does not grow at all.
   */
  playerSnapshot?: Record<string, Player>;
}

export function emptyRoom(): Room {
  return {
    status: 'lobby',
    paused: false,
    startsAt: null,
    pickSeconds: 90,
    deadline: null,
    commissionerId: null,
    drafters: [],
    picks: [],
    createdAt: Date.now(),
    startedAt: null,
  };
}

/** Drafter with the private token stripped — safe to send to any browser. */
export type PublicDrafter = Omit<Drafter, 'token'>;

export interface PublicRoom
  extends Omit<Room, 'drafters' | 'playerSnapshot' | 'season' | 'seasonChosenIn'> {
  /** Always resolved - browsers never have to work out the default. */
  season: number;
  drafters: PublicDrafter[];
  onClockSlot: number | null;
  onClockDrafterId: string | null;
  currentRound: number;
  currentPickInRound: number;
  totalPicks: number;
  serverNow: number;
}

/**
 * A finished draft, frozen. The player rows are snapshotted deliberately:
 * exports resolve picks through the LIVE ESPN pool, so next season those ids
 * mean something else or nothing, and an archive of bare ids reads back as a
 * list of blanks. Only drafted players are kept - at most drafters * 7 rows.
 */
export interface ArchivedDraft {
  id: string;
  label: string;
  /** When it was archived, not when it was drafted. */
  at: number;
  test: boolean;
  /** Absent on drafts archived before seasons were per-room; see archiveSeason(). */
  season?: number;
  status: RoomStatus;
  pickSeconds: number;
  startedAt: number | null;
  drafters: PublicDrafter[];
  picks: Pick[];
  players: Player[];
}

/** An old archive has no season, but it was drafted in the year it started. */
export function archiveSeason(d: { season?: number; startedAt: number | null; at: number }): number {
  return d.season ?? new Date(d.startedAt ?? d.at).getFullYear();
}

/** The index row. Small on purpose - the list page must never load drafts. */
export interface ArchiveSummary {
  id: string;
  label: string;
  at: number;
  test: boolean;
  season?: number;
  drafters: number;
  picks: number;
}
