'use client';

import { useCallback, useEffect, useState } from 'react';
import type { ArchiveSummary } from '@/lib/types';

export default function DraftsPage() {
  const [drafts, setDrafts] = useState<ArchiveSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // A static list: fetched once, no interval. It must not inherit the draft
  // board's polling reflex - nothing here changes on its own.
  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/drafts', { cache: 'no-store' });
      const data = await res.json();
      if (data.error) setError(data.error);
      else setDrafts(data.drafts ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function remove(row: ArchiveSummary) {
    if (!confirm(`Delete the test draft "${row.label}"?`)) return;
    setBusyId(row.id);
    setError(null);
    try {
      const res = await fetch(`/api/drafts/${row.id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Delete failed');
      setDrafts((cur) => (cur ?? []).filter((d) => d.id !== row.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="wrap stack">
      <div className="topbar">
        <div className="brand">
          <h1>Saved drafts</h1>
          <p className="note" style={{ margin: 0 }}>
            Every draft is archived automatically when the room is reset, so the
            reset button stops being the thing that destroys last year.
          </p>
        </div>
        <a className="dl" href="/">← Back to the draft</a>
      </div>

      {error && <div className="err">{error}</div>}

      <div className="panel">
        {drafts === null ? (
          <p className="note" style={{ margin: 0 }}>Loading…</p>
        ) : drafts.length === 0 ? (
          <p className="note" style={{ margin: 0 }}>
            Nothing saved yet. Finish or reset a draft and it will appear here.
          </p>
        ) : (
          <ul className="drafts">
            {drafts.map((d) => (
              <li key={d.id} className="draftrow">
                <div className="dmeta">
                  <div className="dname">
                    {d.label}
                    {d.test && <span className="testtag">TEST</span>}
                  </div>
                  <div className="note">
                    {d.season ? `${d.season} season · ` : ''}
                    {new Date(d.at).toLocaleString()} · {d.drafters} teams ·{' '}
                    {d.picks} picks
                  </div>
                </div>
                <div className="row">
                  <a className="dl primary-dl" href={`/api/export?draft=${d.id}&format=rosters`}>
                    ⬇ Rosters CSV
                  </a>
                  <a className="dl" href={`/api/export?draft=${d.id}&format=picks`}>
                    ⬇ Picks CSV
                  </a>
                  <a
                    className="dl"
                    href={`/api/export?draft=${d.id}&format=json`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    View JSON
                  </a>
                  {/* Only test drafts can be removed. A real draft is one a
                      year at ~24 KB, so deleting one solves nothing the league
                      has - the button's only realistic use is losing a season
                      by accident. */}
                  {d.test && (
                    <button
                      className="sm danger"
                      disabled={busyId === d.id}
                      onClick={() => remove(d)}
                    >
                      {busyId === d.id ? 'Deleting…' : 'Delete'}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="note" style={{ margin: 0 }}>
        Downloads read each draft&apos;s own snapshot of the player pool, so a
        draft from a past season still exports with real names and stats rather
        than a column of blanks. Real drafts are kept permanently — only test
        drafts can be deleted here.
      </p>
    </div>
  );
}
