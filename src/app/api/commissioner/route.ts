import { getStore } from '@/lib/store';
import {
  toPublicRoom, drafterByToken, commissionerIsStale, DraftError,
} from '@/lib/draft';
import { json, fail, body } from '@/lib/api';

export const dynamic = 'force-dynamic';

/**
 * Two ways the role moves, both from a phone, neither needing a secret:
 *
 *  - transfer ({ drafterId }): the holder hands it over deliberately.
 *  - claim    ({ claim: true }): anyone takes it once the holder has gone
 *    quiet past COMMISSIONER_IDLE_MS, which is the case where the holder
 *    cannot act because they have vanished.
 */
export async function POST(req: Request) {
  try {
    const { token, drafterId, claim } = await body<{
      token?: string;
      drafterId?: string;
      claim?: boolean;
    }>(req);
    const store = await getStore();

    const { room } = await store.update((r) => {
      const me = drafterByToken(r, token ?? null);
      if (!me) throw new DraftError('Unknown drafter.', 403);

      if (claim === true) {
        if (r.commissionerId === me.id) return null; // already yours
        if (!commissionerIsStale(r)) {
          throw new DraftError(
            'The commissioner is still here. Ask them to hand it over.',
            409
          );
        }
        r.commissionerId = me.id;
        return null;
      }

      if (r.commissionerId !== me.id) {
        throw new DraftError('Only the commissioner can hand over the role.', 403);
      }
      const target = r.drafters.find((d) => d.id === drafterId);
      if (!target) throw new DraftError('No such drafter.');
      if (target.bot) throw new DraftError('A robot cannot run the draft.');
      r.commissionerId = target.id;
      return null;
    });

    return json({ room: toPublicRoom(room) });
  } catch (err) {
    return fail(err);
  }
}
