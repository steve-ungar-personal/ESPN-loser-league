import { promises as fs } from 'fs';
import path from 'path';
import { emptyRoom, type Room, type ArchivedDraft, type ArchiveSummary } from '../types';
import type { DraftStore } from './index';

const DATA_DIR = path.join(process.cwd(), '.data');
const FILE = path.join(DATA_DIR, 'room.json');
const TMP = path.join(DATA_DIR, 'room.tmp.json');
const DRAFTS_DIR = path.join(DATA_DIR, 'drafts');
const INDEX = path.join(DRAFTS_DIR, 'index.json');

/**
 * Archive ids reach the filesystem as a path segment, so anything that could
 * escape the directory has to be refused rather than sanitised.
 */
function safeId(id: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error('Bad archive id.');
  return id;
}

/**
 * JSON-file backed store for local dev.
 *
 * Correct only because `next dev` is a single process: the mutex below is
 * in-process. On serverless this class does not work at all (read-only fs,
 * many instances) - that is what the Redis adapter is for.
 */
export class FileStore implements DraftStore {
  private queue: Promise<unknown> = Promise.resolve();
  private cached: Room | null = null;

  private async load(): Promise<Room> {
    if (this.cached) return this.cached;
    try {
      const raw = await fs.readFile(FILE, 'utf8');
      this.cached = JSON.parse(raw) as Room;
    } catch {
      this.cached = emptyRoom();
    }
    return this.cached;
  }

  private async persist(room: Room): Promise<void> {
    await fs.mkdir(DATA_DIR, { recursive: true });
    // Write-then-rename so a crash mid-write cannot leave a truncated file.
    await fs.writeFile(TMP, JSON.stringify(room, null, 2), 'utf8');
    await fs.rename(TMP, FILE);
    this.cached = room;
  }

  async read(): Promise<Room> {
    return this.load();
  }

  /** Serializes every mutation through a single promise chain. */
  async update<T>(fn: (room: Room) => T): Promise<{ room: Room; result: T }> {
    const run = this.queue.then(async () => {
      const room = await this.load();
      const result = fn(room);
      await this.persist(room);
      return { room, result };
    });
    // Keep the chain alive even if this mutation throws.
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async loadIndex(): Promise<ArchiveSummary[]> {
    try {
      return JSON.parse(await fs.readFile(INDEX, 'utf8')) as ArchiveSummary[];
    } catch {
      return [];
    }
  }

  private async saveIndex(rows: ArchiveSummary[]): Promise<void> {
    await fs.mkdir(DRAFTS_DIR, { recursive: true });
    await fs.writeFile(INDEX, JSON.stringify(rows, null, 2), 'utf8');
  }

  async archive(draft: ArchivedDraft): Promise<void> {
    await fs.mkdir(DRAFTS_DIR, { recursive: true });
    await fs.writeFile(
      path.join(DRAFTS_DIR, `${safeId(draft.id)}.json`),
      JSON.stringify(draft, null, 2),
      'utf8'
    );
    const rows = (await this.loadIndex()).filter((r) => r.id !== draft.id);
    rows.push({
      id: draft.id,
      label: draft.label,
      at: draft.at,
      test: draft.test,
      season: draft.season,
      drafters: draft.drafters.length,
      picks: draft.picks.length,
    });
    await this.saveIndex(rows);
  }

  async listArchives(): Promise<ArchiveSummary[]> {
    return (await this.loadIndex()).sort((a, b) => b.at - a.at);
  }

  async readArchive(id: string): Promise<ArchivedDraft | null> {
    try {
      const raw = await fs.readFile(path.join(DRAFTS_DIR, `${safeId(id)}.json`), 'utf8');
      return JSON.parse(raw) as ArchivedDraft;
    } catch {
      return null;
    }
  }

  async deleteArchive(id: string): Promise<void> {
    // Index first: a failure after this leaves an unreferenced file, which is
    // invisible and harmless. The other order leaves a row pointing at nothing.
    await this.saveIndex((await this.loadIndex()).filter((r) => r.id !== id));
    await fs.rm(path.join(DRAFTS_DIR, `${safeId(id)}.json`), { force: true });
  }
}
