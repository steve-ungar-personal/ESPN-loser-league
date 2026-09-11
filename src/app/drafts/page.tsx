'use client';

import { useCallback, useEffect, useState } from 'react';
import type { ArchiveSummary } from '@/lib/types';

/** Drafts saved before the season was recorded were drafted the year they were saved. */
function draftYear(d: ArchiveSummary): number {
  return d.season ?? new Date(d.at).getFullYear();
}

/** True when the label carries something the row does not already say. */
function renamed(d: ArchiveSummary): boolean {
  const year = String(draftYear(d));
  const label = d.label.trim();
  if (label === year || label === `${year} season` || label === `${year} draft`) return false;
  // Drafts saved before this were labelled with a timestamp, which would sit
  // here repeating the date and time printed right below it.
  return Number.isNaN(Date.parse(label));
}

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
            Every draft saves itself the moment it finishes, and again if the
            room is reset — so nothing here depends on anyone remembering to
            press a button on draft night.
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
                  {/* The year is what anyone is actually looking for in this
                      list - "the 2026 draft" - so it leads, and the day and
                      time that tell two drafts of one year apart follow it.
                      A name someone typed is kept, but only when it says
                      something the year has not already said. */}
                  <div className="dname">
                    <span className="dyear">{draftYear(d)}</span>
                    {renamed(d) && <span className="dlabel">{d.label}</span>}
                    {d.test && <span className="testtag">TEST</span>}
                  </div>
                  <div className="note">
                    {new Date(d.at).toLocaleString()} · {d.drafters} teams ·{' '}
                    {d.picks} picks
                  </div>
                </div>
                <div className="row">
                  {/* First, and always the same width whether or not this row
                      has one, so the downloads line up straight down the
                      list. Only test drafts can be removed: a real draft is
                      one a year at ~24 KB, so deleting one solves nothing the
                      league has - the button's only realistic use is losing a
                      season by accident. */}
                  {d.test ? (
                    <button
                      className="sm danger dact"
                      disabled={busyId === d.id}
                      onClick={() => remove(d)}
                    >
                      {busyId === d.id ? 'Deleting…' : 'Delete'}
                    </button>
                  ) : (
                    <span className="dact" aria-hidden="true" />
                  )}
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
