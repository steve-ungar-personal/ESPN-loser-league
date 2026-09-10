import { randomUUID } from 'crypto';
import { getStore } from '@/lib/store';
import { getPlayers } from '@/lib/espn';
import { seasonOf } from '@/lib/season';
import {
  drafterByToken, requireAdmin, buildArchive, DraftError,
} from '@/lib/draft';
import { json, fail, body } from '@/lib/api';
import type { Player } from '@/lib/types';

export const dynamic = 'force-dynamic';

/**
 * The list. Unauthenticated on purpose: every other read route here is
 * (/api/state, /api/players, /api/export), and once tokens are stripped there
 * is nothing private in an archive.
 *
 * Returns summaries only. Loading each full draft to render a list would cost
 * ~24 KB apiece and undo the reason archives live outside the room key.
 */
export async function GET() {
  try {
    const store = await getStore();
    return json({ drafts: await store.listArchives() });
  } catch (err) {
    return fail(err);
  }
}

/** "Save results" - archives the current room without clearing it, under a name. */
export async function POST(req: Request) {
  try {
    const { token, label } = await body<{ token?: string; label?: string }>(req);
    const store = await getStore();
    const room = await store.read();

    requireAdmin(room, drafterByToken(room, token ?? null), 'save the results');
    if (room.picks.length === 0) throw new DraftError('There is nothing to save yet.');

    const season = seasonOf(room);
    const clean = (label ?? '').trim().slice(0, 60) || `${season} season`;
    // The pick-time snapshot carries the players; the live pool is only a
    // fallback for rooms drafted before it existed, so a dead ESPN call must
    // not be able to block a save.
    let players: Player[] = [];
    try {
      players = await getPlayers(season);
    } catch (err) {
      console.error('[drafts] player pool unavailable, using the snapshot:', err);
    }
    const byId = new Map(players.map((p) => [p.id, p]));
    const draft = buildArchive(room, byId, clean, randomUUID().slice(0, 8));
    await store.archive(draft);

    return json({ saved: { id: draft.id, label: draft.label, at: draft.at } });
  } catch (err) {
    return fail(err);
  }
}
