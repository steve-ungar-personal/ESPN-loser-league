import { getStore } from '@/lib/store';
import { getPlayers } from '@/lib/espn';
import { toPublicRoom, drafterByToken, requireAdmin, DraftError } from '@/lib/draft';
import { seasonOf, parseSeason, seasonRangeMessage, currentYear } from '@/lib/season';
import { json, fail, body } from '@/lib/api';

export const dynamic = 'force-dynamic';

/** Sets the draft year from the lobby. Open to anyone seated, like every lobby action. */
export async function POST(req: Request) {
  try {
    const { token, season } = await body<{ token?: string; season?: number | string }>(req);
    const chosen = parseSeason(season);
    if (chosen === null) throw new DraftError(seasonRangeMessage());

    const store = await getStore();
    const before = await store.read();
    requireAdmin(before, drafterByToken(before, token ?? null), 'change the draft year');

    // Load the year before switching everyone's board to it. A year ESPN does
    // not have then fails for the person who typed it, and the lobby keeps a
    // working pool.
    await getPlayers(chosen);

    const { room } = await store.update((r) => {
      requireAdmin(r, drafterByToken(r, token ?? null), 'change the draft year');
      if (r.status !== 'lobby') {
        // The year box saves on blur, which fires on the way to the Start
        // button - and Start carries the same year in itself.
        if (seasonOf(r) === chosen) return null;
        throw new DraftError('The draft year can only change in the lobby.', 409);
      }
      r.season = chosen;
      r.seasonChosenIn = currentYear();
      return null;
    });

    return json({ room: toPublicRoom(room) });
  } catch (err) {
    return fail(err);
  }
}
