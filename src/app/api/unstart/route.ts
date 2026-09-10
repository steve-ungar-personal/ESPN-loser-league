import { getStore } from '@/lib/store';
import { toPublicRoom, drafterByToken, inStartGrace, DraftError } from '@/lib/draft';
import { json, fail, body } from '@/lib/api';

export const dynamic = 'force-dynamic';

/**
 * The 30-second undo on Start, open to ANY drafter.
 *
 * Inside the opening grace the draft is live but provably empty - applyPick
 * refuses every pick until startsAt passes - so there is nothing to protect
 * and no reason to gate this on the person who just started it by mistake.
 * After the grace lapses the role is real and this stops working.
 */
export async function POST(req: Request) {
  try {
    const { token } = await body<{ token?: string }>(req);
    const store = await getStore();

    const { room } = await store.update((r) => {
      const me = drafterByToken(r, token ?? null);
      if (!me) throw new DraftError('Unknown drafter.', 403);
      if (!inStartGrace(r)) {
        throw new DraftError('The draft is already under way.', 409);
      }

      r.status = 'lobby';
      r.paused = false;
      r.startsAt = null;
      r.deadline = null;
      r.startedAt = null;
      r.commissionerId = null;
      // A test start invented the robots; un-starting takes them back out.
      r.drafters = r.drafters.filter((d) => !d.bot);
      r.test = false;
      return null;
    });

    return json({ room: toPublicRoom(room) });
  } catch (err) {
    return fail(err);
  }
}
