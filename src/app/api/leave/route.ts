import { getStore } from '@/lib/store';
import { toPublicRoom, drafterByToken, DraftError } from '@/lib/draft';
import { json, fail, body } from '@/lib/api';

export const dynamic = 'force-dynamic';

/**
 * Actually removes a drafter, which "Leave / change name" never did - it only
 * cleared localStorage, stranding the leaver: their name and slot stayed
 * taken, so rejoining as themselves failed, while their ghost seat kept
 * inflating totalPicks and collecting autopicks.
 *
 * Omitting drafterId means "me"; supplying one is a kick. Both are lobby-only,
 * for the same reason: removing mid-draft would renumber slots and corrupt the
 * snake order and every pick already made.
 */
export async function POST(req: Request) {
  try {
    const { token, drafterId } = await body<{ token?: string; drafterId?: string }>(req);
    const store = await getStore();

    const { room } = await store.update((r) => {
      const me = drafterByToken(r, token ?? null);
      if (!me) throw new DraftError('Unknown drafter.', 403);
      if (r.status !== 'lobby') {
        throw new DraftError(
          'The draft has started, so seats are fixed. Reset it first.',
          409
        );
      }

      const target = drafterId ? r.drafters.find((d) => d.id === drafterId) : me;
      if (!target) throw new DraftError('No such drafter.');

      r.drafters = r.drafters.filter((d) => d.id !== target.id);
      // Nobody owns a lobby, but be explicit rather than leaving a dangling id.
      if (r.commissionerId === target.id) r.commissionerId = null;
      return null;
    });

    return json({ room: toPublicRoom(room) });
  } catch (err) {
    return fail(err);
  }
}
