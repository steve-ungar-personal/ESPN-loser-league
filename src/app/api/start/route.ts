import { randomUUID } from 'crypto';
import { getStore } from '@/lib/store';
import { toPublicRoom, drafterByToken, DraftError } from '@/lib/draft';
import {
  MIN_PICK_SECONDS, MAX_PICK_SECONDS, START_DELAY_SECONDS, BOT_COUNT,
} from '@/lib/roster';
import { getPlayers } from '@/lib/espn';
import { seasonOf, parseSeason, seasonRangeMessage, currentYear } from '@/lib/season';
import { json, fail, body } from '@/lib/api';
import type { Drafter } from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    // pickSeconds arrives as a number normally, but an emptied number input
    // sends '' - accept both so the check below can reject it properly.
    const { token, pickSeconds, testMode, season } = await body<{
      token?: string;
      pickSeconds?: number | string;
      testMode?: boolean;
      season?: number | string;
    }>(req);
    const store = await getStore();

    // Start carries the year that is in the lobby box, so a year typed and
    // not yet saved still counts. A draft whose pool will not load would have
    // nothing to draft or autopick from, so that is checked before starting.
    let chosen: number | null = null;
    if (season !== undefined && season !== null && season !== '') {
      chosen = parseSeason(season);
      if (chosen === null) throw new DraftError(seasonRangeMessage());
      await getPlayers(chosen);
    }

    const { room } = await store.update((r) => {
      const me = drafterByToken(r, token ?? null);
      if (!me) throw new DraftError('Unknown drafter.', 403);
      if (r.status !== 'lobby') throw new DraftError('Draft already started.', 409);

      // Test mode is never inferred from the drafter count: a real draft
      // night where one person has joined so far must still say "need 2".
      const solo = testMode === true && r.drafters.length === 1;
      if (!solo && r.drafters.length < 2) {
        throw new DraftError('Need at least 2 drafters to start.');
      }

      // Reject an out-of-range timer rather than silently keeping the default -
      // entering 5 and getting 1:30 with no explanation is worse than an error.
      if (pickSeconds !== undefined && pickSeconds !== null && pickSeconds !== '') {
        const secs = Number(pickSeconds);
        if (!Number.isFinite(secs) || secs < MIN_PICK_SECONDS || secs > MAX_PICK_SECONDS) {
          throw new DraftError(
            `Seconds per pick must be between ${MIN_PICK_SECONDS} and ${MAX_PICK_SECONDS}.`
          );
        }
        r.pickSeconds = Math.round(secs);
      }

      // People claim any position they like in the lobby (1, 4, 9...), but
      // snake order needs a contiguous 1..N. Compress, preserving their order.
      r.drafters.sort((a, b) => a.slot - b.slot);
      r.drafters.forEach((d, i) => {
        d.slot = i + 1;
      });

      // Robots are appended AFTER compression, so the human keeps slot 1.
      // They need no clock of their own: a robot is a drafter nobody clicks
      // for, and runAutopickIfExpired already fills a lapsed deadline.
      if (solo) {
        for (let i = 0; i < BOT_COUNT; i++) {
          const bot: Drafter = {
            id: randomUUID(),
            name: `Robo ${r.drafters.length + 1}`,
            slot: r.drafters.length + 1,
            // Never returned to any caller; exists only so token checks work.
            token: randomUUID(),
            joinedAt: Date.now(),
            bot: true,
          };
          r.drafters.push(bot);
        }
        r.test = true;
      } else {
        r.test = false;
      }

      // Pressing Start is what assigns the role. Friendly league: it always
      // moves to whoever started, rather than sticking to a previous holder.
      r.commissionerId = me.id;

      // Pinned, so the draft keeps its season however long it runs.
      r.season = chosen ?? seasonOf(r);
      r.seasonChosenIn = currentYear();

      r.status = 'active';
      r.paused = false;
      r.startedAt = Date.now();
      // Nobody is on a running clock until every browser has had a chance to
      // notice the draft began; the first pick clock starts after the grace.
      r.startsAt = Date.now() + START_DELAY_SECONDS * 1000;
      r.deadline = r.startsAt + r.pickSeconds * 1000;
      return null;
    });

    return json({ room: toPublicRoom(room) });
  } catch (err) {
    return fail(err);
  }
}
