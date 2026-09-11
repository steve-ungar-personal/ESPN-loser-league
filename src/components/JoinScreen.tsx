'use client';
import { useState } from 'react';
import type { PublicRoom } from '@/lib/types';

export default function JoinScreen({
  room, onJoin, onWatch, onStartOver, busy, error,
}: {
  room: PublicRoom | null;
  onJoin: (name: string, slot: number) => void;
  onWatch: (drafterId: string) => void;
  onStartOver: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [name, setName] = useState('');
  const [slot, setSlot] = useState(1);

  const taken = new Set((room?.drafters ?? []).map((d) => d.slot));
  // Nothing is claimed until the room has loaded - a room that had not
  // arrived yet used to read as "already started" on every page load.
  const lobby = room?.status === 'lobby';
  const running = room?.status === 'active';
  const complete = room?.status === 'complete';
  // Only drafters already in the room can be watched: binding to a bare spot
  // number would follow the wrong team once Start compresses the slots.
  const watchable = (room?.drafters ?? []).filter((d) => !d.bot);

  return (
    <div className="panel stack" style={{ maxWidth: 460, margin: '48px auto' }}>
      <h1>Juan Pena Memorial Loser League</h1>
      <p className="note">
        Draft from the players still undrafted in the {room ? `${room.season} ` : ''}ESPN league.
        {lobby && ' Enter your name and the draft position you want.'}
      </p>

      {!room && !error && <p className="note">Loading…</p>}

      {lobby && (
        <>
          <label className="field">
            Your name
            <input
              value={name}
              maxLength={24}
              placeholder="e.g. Steve"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) onJoin(name, slot); }}
            />
          </label>

          <label className="field">
            Draft position
            <select value={slot} onChange={(e) => setSlot(Number(e.target.value))}>
              {Array.from({ length: 16 }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n} disabled={taken.has(n)}>
                  {n}{taken.has(n) ? ' — taken' : ''}
                </option>
              ))}
            </select>
          </label>

          <p className="note">
            Gaps get closed when the draft starts — if only 3 people join at
            positions 1, 5 and 9, they become 1, 2 and 3 in that order.
          </p>

          {error && <div className="err">{error}</div>}

          <button className="primary" disabled={busy || !name.trim()} onClick={() => onJoin(name, slot)}>
            {busy ? 'Joining…' : 'Join draft'}
          </button>
        </>
      )}

      {running && (
        <div className="err">
          The {room.season} draft is under way, so no new drafters can join.
        </div>
      )}

      {/* A finished room is where next year starts, so it must never need the
          commissioner's browser: anyone here can close it out. Reset saves
          the results under Saved drafts before clearing anything. */}
      {complete && (
        <>
          <p style={{ margin: 0 }}>
            <strong>The {room.season} draft is complete</strong>
            <span className="note"> — {room.picks.length} picks by {room.drafters.length} teams.</span>
          </p>
          <div className="row exports">
            <a className="dl primary-dl" href="/api/export?format=rosters">⬇ Rosters CSV</a>
            <a className="dl" href="/api/export?format=picks">⬇ Picks CSV</a>
            <a className="dl" href="/api/export?format=json" target="_blank" rel="noreferrer">
              View JSON
            </a>
          </div>
          <button className="primary" disabled={busy} onClick={onStartOver}>
            Exit to lobby
          </button>
          <p className="note" style={{ margin: 0 }}>
            The {room.season} results are already saved under Saved drafts.
            This clears the board and opens an empty lobby for everyone.
          </p>
        </>
      )}

      {!lobby && error && <div className="err">{error}</div>}

      {room && room.drafters.length > 0 && (
        <div>
          <h2>{lobby ? 'In the lobby' : 'Teams'} ({room.drafters.length})</h2>
          <ul className="picks">
            {room.drafters.map((d) => (
              <li key={d.id}>
                <span>{d.bot ? `🤖 ${d.name}` : d.name}</span>
                <span className="pickno">#{d.slot}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Watching takes no seat and writes nothing to the room, so it adds no
          phantom picks - unlike joining just to follow along, where autopick
          would dutifully fill the spectator's roster. */}
      {watchable.length > 0 && (
        <div>
          <h2>{complete ? 'See the final board' : 'Or just watch'}</h2>
          <p className="note" style={{ marginTop: 0 }}>
            {complete
              ? 'Pick a team to see the board from their side.'
              : 'Follow the draft without taking a seat. Pick whose team to mirror — you will see their board, and never a Draft button.'}
          </p>
          <div className="row">
            {watchable.map((d) => (
              <button key={d.id} className="sm" onClick={() => onWatch(d.id)}>
                {complete ? d.name : `Watch ${d.name}`}
              </button>
            ))}
          </div>
        </div>
      )}

      <p className="note" style={{ textAlign: 'center', margin: 0 }}>
        <a className="dl" href="/drafts">Saved drafts</a>
      </p>
    </div>
  );
}
