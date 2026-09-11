import { getStore } from '@/lib/store';
import { getPlayers } from '@/lib/espn';
import {
  toPublicRoom, runAutopickIfExpired, drafterByToken, autopickDue, withDrafted,
} from '@/lib/draft';
import { seasonOf } from '@/lib/season';
import { saveArchiveQuietly, needsSaving } from '@/lib/archiving';
import { json, fail } from '@/lib/api';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const token = req.headers.get('x-draft-token');
    const store = await getStore();

    // Presence is free here: this update() runs on every poll regardless, so
    // a lastSeenAt stamp costs no extra round trip and no extra CAS
    // contention. It is what the idle-commissioner takeover reads.
    let { room } = await store.update((r) => {
      const me = drafterByToken(r, token);
      if (me) me.lastSeenAt = Date.now();
      return null;
    });

    // Any poll can trigger a lapsed autopick, so the draft never stalls on
    // someone who closed their laptop. The pool is per season and the season
    // is on the room, so it can only be fetched once the room has been read -
    // and only a lapsed clock needs it at all. The store lock keeps the pick
    // single-shot; runAutopickIfExpired re-checks against fresh state.
    if (autopickDue(room)) {
      const pool = await getPlayers(seasonOf(room));
      ({ room } = await store.update((r) => {
        // Against the fresh room, so roster counts see every pick made so far.
        const players = withDrafted(r, pool);
        return runAutopickIfExpired(r, players, new Map(players.map((p) => [p.id, p])));
      }));
    }

    // A draft finished by autopick saves itself too - whoever's poll made the
    // last pick writes it. Once saved this is a comparison, not a write.
    if (room.status === 'complete' && needsSaving(room)) await saveArchiveQuietly(store);

    const me = drafterByToken(room, token);
    return json({ room: toPublicRoom(room), meId: me?.id ?? null });
  } catch (err) {
    return fail(err);
  }
}
