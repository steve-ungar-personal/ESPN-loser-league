import { getPlayers, espnConfig } from '@/lib/espn';
import { getStore } from '@/lib/store';
import { DraftError } from '@/lib/draft';
import { seasonOf, parseSeason, seasonRangeMessage } from '@/lib/season';
import { json, fail } from '@/lib/api';

export const dynamic = 'force-dynamic';

/**
 * The undrafted pool for one season. Browsers ask for the season they see on
 * the room, so a board never shows one year while the server drafts another;
 * without one, the room's own season is used.
 */
export async function GET(req: Request) {
  try {
    const params = new URL(req.url).searchParams;
    const force = params.get('refresh') === '1';

    let season: number;
    const asked = params.get('season');
    if (asked) {
      const s = parseSeason(asked);
      if (s === null) throw new DraftError(seasonRangeMessage());
      season = s;
    } else {
      season = seasonOf(await (await getStore()).read());
    }

    const players = await getPlayers(season, force);
    return json({ players, season, config: { ...espnConfig, season } });
  } catch (err) {
    return fail(err);
  }
}
