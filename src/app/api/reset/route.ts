import { randomUUID } from 'crypto';
import { getStore } from '@/lib/store';
import {
  toPublicRoom, drafterByToken, requireResetter, buildArchive, DraftError,
} from '@/lib/draft';
import { getPlayers } from '@/lib/espn';
import { seasonOf } from '@/lib/season';
import { json, fail, body } from '@/lib/api';
import type { Player } from '@/lib/types';

export const dynamic = 'force-dynamic';

/** "2026-09-09 7:12pm" is more use in a list than a bare id. */
function autoLabel(d = new Date()): string {
  return d.toLocaleString('en-US', {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit',
  });
}

export async function POST(req: Request) {
  try {
    const { token, clearDrafters } = await body<{
      token?: string;
      clearDrafters?: boolean;
    }>(req);
    const store = await getStore();

    // Archive BEFORE clearing, and outside store.update(). Reset is the
    // emergency button: if the archive write fails it must still reset, so a
    // failure here logs rather than throws.
    const before = await store.read();
    requireResetter(before, drafterByToken(before, token ?? null), clearDrafters === true);

    if (before.picks.length > 0) {
      try {
        // The pick-time snapshot is what actually carries the players, so a
        // dead ESPN call must not stop the archive - the live pool only ever
        // fills in for rooms drafted before that snapshot existed.
        let players: Player[] = [];
        try {
          players = await getPlayers(seasonOf(before));
        } catch (err) {
          console.error('[reset] player pool unavailable, using the snapshot:', err);
        }
        // Names must be captured now: clearDrafters is about to wipe them,
        // and an archive of picks attributed to nameless ids is worthless.
        await store.archive(
          buildArchive(
            before,
            new Map(players.map((p) => [p.id, p])),
            autoLabel(),
            randomUUID().slice(0, 8)
          )
        );
      } catch (err) {
        console.error('[reset] archive failed, resetting anyway:', err);
      }
    }

    const { room } = await store.update((r) => {
      // Re-checked against fresh state: an undo can reopen a finished draft
      // between the read above and this write.
      requireResetter(r, drafterByToken(r, token ?? null), clearDrafters === true);

      r.picks = [];
      // The snapshot only ever describes picks, and those are gone (and
      // archived above). Kept, it would ride along on every poll's read and
      // write of the room, one draft's worth larger each season.
      delete r.playerSnapshot;
      r.status = 'lobby';
      r.paused = false;
      r.startsAt = null;
      r.deadline = null;
      r.startedAt = null;
      r.commissionerId = null;

      // Robots belong to the test draft that created them. Leaving them here
      // would strand a lobby holding three drafters nobody can remove.
      r.drafters = clearDrafters ? [] : r.drafters.filter((d) => !d.bot);
      r.test = false;
      return null;
    });

    return json({ room: toPublicRoom(room) });
  } catch (err) {
    return fail(err);
  }
}
