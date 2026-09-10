import { getStore } from '@/lib/store';
import {
  toPublicRoom, drafterByToken, requireAdmin, applyUndo,
} from '@/lib/draft';
import { json, fail, body } from '@/lib/api';

export const dynamic = 'force-dynamic';

/**
 * Pops exactly one pick, and only while paused. One press, one pick: to walk
 * back three the commissioner presses it three times, then unpauses.
 *
 * Going through store.update() is what stops it racing an in-flight pick, and
 * removing only the LAST pick is what keeps pick.overall consistent, since
 * that number is derived from picks.length.
 */
export async function POST(req: Request) {
  try {
    const { token } = await body<{ token?: string }>(req);
    const store = await getStore();

    const { room, result } = await store.update((r) => {
      requireAdmin(r, drafterByToken(r, token ?? null), 'undo a pick');
      return applyUndo(r);
    });

    return json({ undone: result, room: toPublicRoom(room) });
  } catch (err) {
    return fail(err);
  }
}
