import { getPlayers, espnConfig } from '@/lib/espn';
import { getStore } from '@/lib/store';
import { DraftError, withDrafted } from '@/lib/draft';
import { seasonOf, parseSeason, seasonRangeMessage } from '@/lib/season';
import { json, fail } from '@/lib/api';

export const dynamic = 'force-dynamic';

/**
 * The undrafted pool for one season. Browsers ask for the season they see on
 * the room, so a board never shows one year while the server drafts another;
 * without one, the room's own season is used.
 *
 * For the room's season it also carries every drafted player, from the room's
 * pick-time snapshot. The real league picks those players up in free agency
 * once the draft is over, and a board loaded after that would otherwise show
 * rosters of bare ids. They are already on a pick, so no board lists them as
 * available.
 */
export async function GET(req: Request) {
  try {
    const params = new URL(req.url).searchParams;
    const force = params.get('refresh') === '1';
    const room = await (await getStore()).read();

    let season = seasonOf(room);
    const asked = params.get('season');
    if (asked) {
      const s = parseSeason(asked);
      if (s === null) throw new DraftError(seasonRangeMessage());
      season = s;
    }

    const pool = await getPlayers(season, force);
    const players = season === seasonOf(room) ? withDrafted(room, pool) : pool;
    return json({ players, season, config: { ...espnConfig, season } });
  } catch (err) {
    return fail(err);
  }
}
