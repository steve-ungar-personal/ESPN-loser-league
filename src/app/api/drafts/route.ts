import { getStore } from '@/lib/store';
import { drafterByToken, requireAdmin, DraftError } from '@/lib/draft';
import { saveArchive } from '@/lib/archiving';
import { json, fail, body } from '@/lib/api';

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

/**
 * Renames the results. A draft saves itself the moment it finishes, so this
 * puts a name people will recognise on that same saved draft rather than
 * writing a second copy of it.
 */
export async function POST(req: Request) {
  try {
    const { token, label } = await body<{ token?: string; label?: string }>(req);
    const store = await getStore();
    const room = await store.read();

    requireAdmin(room, drafterByToken(room, token ?? null), 'save the results');

    const clean = (label ?? '').trim().slice(0, 60) || undefined;
    const draft = await saveArchive(store, clean);
    if (!draft) throw new DraftError('There is nothing to save yet.');

    return json({ saved: { id: draft.id, label: draft.label, at: draft.at } });
  } catch (err) {
    return fail(err);
  }
}
