import type { Room, ArchivedDraft, ArchiveSummary } from '../types';
import { FileStore } from './fileStore';

/**
 * Everything the draft needs from storage.
 *
 * `update` must be atomic: read, mutate, persist, with no interleaving.
 * That is what stops two people drafting the same player on the same tick.
 * FileStore does it with an in-process mutex (single dev process);
 * RedisStore does it with a compare-and-set (many serverless instances).
 *
 * The archive half is deliberately NOT part of that atomicity. Archives live
 * under their own keys, never inside the room: `jpll:room` is read and
 * rewritten on every poll, so anything kept in it costs its own size in
 * bandwidth on every tick. A summary index makes the list page cheap; the
 * full document is only ever read on demand.
 */
export interface DraftStore {
  read(): Promise<Room>;
  update<T>(fn: (room: Room) => T): Promise<{ room: Room; result: T }>;
  archive(draft: ArchivedDraft): Promise<void>;
  listArchives(): Promise<ArchiveSummary[]>;
  readArchive(id: string): Promise<ArchivedDraft | null>;
  deleteArchive(id: string): Promise<void>;
}

let store: DraftStore | null = null;
let pending: Promise<DraftStore> | null = null;

async function build(): Promise<DraftStore> {
  const kind = (process.env.DRAFT_STORE ?? 'file').toLowerCase();
  if (kind === 'redis') {
    const { createRedisStore } = await import('./redisStore');
    return createRedisStore();
  }

  // FileStore writes to disk and locks in-process - neither works on a
  // serverless host. Fail with something actionable instead of a cryptic
  // EROFS on the first person who tries to join.
  if (process.env.VERCEL || process.env.NETLIFY || process.env.CF_PAGES || process.env.RENDER) {
    throw new Error(
      'The file store cannot run on this host: its disk is not kept. Set DRAFT_STORE=redis ' +
      'plus UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN.'
    );
  }
  return new FileStore();
}

export async function getStore(): Promise<DraftStore> {
  if (store) return store;
  // De-duplicate concurrent cold-start calls so we build exactly one client.
  if (!pending) {
    pending = build().then((s) => {
      store = s;
      pending = null;
      return s;
    });
  }
  return pending;
}
