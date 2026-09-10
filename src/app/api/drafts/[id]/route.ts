import { getStore } from '@/lib/store';
import { DraftError } from '@/lib/draft';
import { json, fail } from '@/lib/api';

export const dynamic = 'force-dynamic';

/** One archived draft, resolved players included. Open, like every other read. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const store = await getStore();
    const draft = await store.readArchive(id);
    if (!draft) throw new DraftError('No such saved draft.', 404);
    return json({ draft });
  } catch (err) {
    return fail(err);
  }
}

/**
 * Deletes a TEST draft. Never a real one, by anybody.
 *
 * There is no authentication here and that is deliberate. Gating on the
 * commissioner does not work - the archive list is not the live room, so after
 * a reset commissionerId is null and nobody would qualify - and it is not
 * needed, because "only me" already exists at no cost as the Upstash Data
 * Browser behind the Vercel login. A real draft is one a year at ~24 KB with
 * roughly 10,800 fitting the free tier, so deleting one solves no problem the
 * league has, while the button's only realistic use is losing a season by
 * accident. If one ever genuinely must go, remove jpll:draft:<id> and its
 * index row in Upstash.
 */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const store = await getStore();

    // The server decides what is a test draft, never the caller. A request
    // claiming "this one is a test" is not believed; room.test is trustworthy
    // precisely because only a test-mode start writes it, server-side.
    const draft = await store.readArchive(id);
    if (!draft) throw new DraftError('No such saved draft.', 404);
    // Archives written before test mode existed have no flag at all, so they
    // fail closed - which is correct: archive/2026 is exactly such a draft.
    if (draft.test !== true) {
      throw new DraftError(
        'Only test drafts can be deleted here. Real drafts are kept.',
        403
      );
    }

    await store.deleteArchive(id);
    return json({ deleted: id });
  } catch (err) {
    return fail(err);
  }
}
