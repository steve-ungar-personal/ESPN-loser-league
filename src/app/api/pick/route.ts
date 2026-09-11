import { getStore } from '@/lib/store';
import { getPlayers } from '@/lib/espn';
import {
  applyPick,
  toPublicRoom,
  drafterByToken,
  runAutopickIfExpired,
  withDrafted,
  DraftError,
} from '@/lib/draft';
import { seasonOf } from '@/lib/season';
import { saveArchiveQuietly, needsSaving } from '@/lib/archiving';
import { json, fail, body } from '@/lib/api';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const { token, playerId } = await body<{ token?: string; playerId?: number }>(req);
    const id = Number(playerId);
    if (!Number.isInteger(id)) throw new DraftError('Missing playerId.');

    const store = await getStore();
    // The season is fixed once a draft starts, so this read cannot go stale
    // on it before the update below.
    const pool = await getPlayers(seasonOf(await store.read()));

    const { room, result } = await store.update((r) => {
      const me = drafterByToken(r, token ?? null);
      if (!me) throw new DraftError('Unknown drafter.', 403);

      // Drafted players can leave ESPN's pool mid-draft; roster limits must
      // still count them, so resolve against the room as it is right now.
      const players = withDrafted(r, pool);
      const byId = new Map(players.map((p) => [p.id, p]));

      // Settle any lapsed clock first, so a stale tab cannot pick into a turn
      // that has already been auto-drafted away.
      runAutopickIfExpired(r, players, byId);

      return applyPick(r, me.id, id, byId, false);
    });

    // The last pick saves the draft, so nobody has to remember to.
    if (room.status === 'complete' && needsSaving(room)) await saveArchiveQuietly(store);

    return json({ pick: result, room: toPublicRoom(room) });
  } catch (err) {
    return fail(err);
  }
}
