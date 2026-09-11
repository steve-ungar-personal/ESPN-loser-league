import { randomUUID } from 'crypto';
import type { DraftStore } from './store';
import { buildArchive, withDrafted } from './draft';
import { getPlayers } from './espn';
import { seasonOf } from './season';
import type { ArchivedDraft, Player, Room } from './types';

/** "Sep 11, 2026, 7:12 PM" is more use in a list than a bare id. */
export function stamp(d = new Date()): string {
  return d.toLocaleString('en-US', {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit',
  });
}

function defaultLabel(room: Room): string {
  const season = seasonOf(room);
  // A finished draft is "the season"; anything else is a draft cut short, and
  // the timestamp is what tells two of those apart in the list.
  return room.status === 'complete' ? `${season} season` : `${season} draft — ${stamp()}`;
}

/**
 * Writes the room to its saved draft.
 *
 * The id is claimed inside the store lock and kept on the room, so the two
 * browsers that notice the last pick on the same tick write one saved draft
 * between them - and a later rename, or the reset that clears the board,
 * updates that same one rather than leaving copies behind. The pick count
 * rides along: an undo and a re-pick change it, and that is what tells a
 * caller the saved copy is behind the room.
 */
export async function saveArchive(
  store: DraftStore,
  label?: string
): Promise<ArchivedDraft | null> {
  const { room, result: entry } = await store.update((r) => {
    if (r.picks.length === 0) return null;
    r.archive = {
      id: r.archive?.id ?? randomUUID().slice(0, 8),
      label: label ?? r.archive?.label ?? defaultLabel(r),
      picks: r.picks.length,
    };
    return r.archive;
  });
  if (!entry) return null;

  // The pick-time snapshot is what actually carries the players, so a dead
  // ESPN call must not stop a save; the live pool only fills in for rooms
  // drafted before that snapshot existed.
  let pool: Player[] = [];
  try {
    pool = await getPlayers(seasonOf(room));
  } catch (err) {
    console.error('[archive] player pool unavailable, using the snapshot:', err);
  }

  const players = withDrafted(room, pool);
  const draft = buildArchive(
    room,
    new Map(players.map((p) => [p.id, p])),
    entry.label,
    entry.id
  );
  await store.archive(draft);
  return draft;
}

/** True when the room holds picks the saved copy does not. */
export function needsSaving(room: Pick<Room, 'picks' | 'archive'>): boolean {
  return room.picks.length > 0 && room.archive?.picks !== room.picks.length;
}

/** Saving must never be able to break the draft it is saving. */
export async function saveArchiveQuietly(store: DraftStore): Promise<void> {
  try {
    await saveArchive(store);
  } catch (err) {
    console.error('[archive] save failed:', err);
  }
}
