import { getStore } from '@/lib/store';
import { getPlayers } from '@/lib/espn';
import { toPublicRoom, runAutopickIfExpired, drafterByToken, autopickDue } from '@/lib/draft';
import { seasonOf } from '@/lib/season';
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
      const players = await getPlayers(seasonOf(room));
      const byId = new Map(players.map((p) => [p.id, p]));
      ({ room } = await store.update((r) => runAutopickIfExpired(r, players, byId)));
    }

    const me = drafterByToken(room, token);
    return json({ room: toPublicRoom(room), meId: me?.id ?? null });
  } catch (err) {
    return fail(err);
  }
}
