import { getStore } from '@/lib/store';
import { toPublicRoom, drafterByToken, requireResetter } from '@/lib/draft';
import { saveArchiveQuietly } from '@/lib/archiving';
import { json, fail, body } from '@/lib/api';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const { token, clearDrafters } = await body<{
      token?: string;
      clearDrafters?: boolean;
    }>(req);
    const store = await getStore();

    // Save BEFORE clearing, and outside store.update(). Reset is the
    // emergency button: if the save fails it must still reset, so a failure
    // there logs rather than throws. A finished draft has already saved
    // itself, and this updates that same saved draft instead of adding a
    // second copy - names included, since clearDrafters is about to wipe them.
    const before = await store.read();
    requireResetter(before, drafterByToken(before, token ?? null), clearDrafters === true);
    if (before.picks.length > 0) await saveArchiveQuietly(store);

    const { room } = await store.update((r) => {
      // Re-checked against fresh state: an undo can reopen a finished draft
      // between the read above and this write.
      requireResetter(r, drafterByToken(r, token ?? null), clearDrafters === true);

      r.picks = [];
      // The snapshot only ever describes picks, and those are gone (and saved
      // above). Kept, it would ride along on every poll's read and write of
      // the room, one draft's worth larger each season.
      delete r.playerSnapshot;
      // Next year's draft is its own saved draft, not an edit of this one's.
      delete r.archive;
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
