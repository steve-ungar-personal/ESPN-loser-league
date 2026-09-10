'use client';
import { useEffect, useState } from 'react';
import type { PublicRoom } from '@/lib/types';
import { ROSTER_SIZE, MIN_PICK_SECONDS, MAX_PICK_SECONDS, BOT_COUNT } from '@/lib/roster';
import { MIN_SEASON, maxSeason, parseSeason, seasonRangeMessage } from '@/lib/season';

export default function Lobby({
  room, meId, onStart, onKick, onSeason,
  busy, error, poolCount, poolBusy, onRefreshPool,
}: {
  room: PublicRoom;
  meId: string | null;
  onStart: (pickSeconds: number, testMode: boolean, season: number) => void;
  onKick: (drafterId: string) => void;
  onSeason: (season: number) => void;
  busy: boolean;
  error: string | null;
  poolCount: number;
  poolBusy: boolean;
  onRefreshPool: () => void;
}) {
  const [secs, setSecs] = useState(room.pickSeconds);
  const [testMode, setTestMode] = useState(false);
  const [alerts, setAlerts] = useState<string>('default');
  const [year, setYear] = useState(String(room.season));

  // Anyone in the lobby can change the year, so follow the room when they do.
  useEffect(() => {
    setYear(String(room.season));
  }, [room.season]);

  useEffect(() => {
    try {
      if ('Notification' in window) setAlerts(Notification.permission);
    } catch {
      setAlerts('unsupported');
    }
  }, []);

  // Nobody owns a lobby. Every action here is open to every drafter, because
  // there is nothing to destroy and gating an empty room is exactly what left
  // a real draft unstartable on 2026-09-02. Start is what assigns the role.
  const canAct = meId !== null;
  const solo = room.drafters.length === 1;
  const enough = room.drafters.length >= 2 || (solo && testMode);
  const chosenYear = parseSeason(year);

  function saveYear() {
    if (chosenYear !== null && chosenYear !== room.season) onSeason(chosenYear);
  }

  async function askAlerts() {
    try {
      const res = await Notification.requestPermission();
      setAlerts(res);
    } catch {
      setAlerts('unsupported');
    }
  }

  return (
    <div className="panel stack" style={{ maxWidth: 520, margin: '48px auto' }}>
      <h1>Waiting to start the {room.season} draft</h1>
      <p className="note">
        {room.drafters.length} drafter{room.drafters.length === 1 ? '' : 's'} in.
        {' '}Each drafts {ROSTER_SIZE} players ({room.drafters.length * ROSTER_SIZE} picks total).
      </p>

      <ul className="picks">
        {room.drafters.map((d) => (
          <li key={d.id}>
            <span>
              {d.name}
              {d.id === meId && <span className="note"> — you</span>}
            </span>
            <span className="row" style={{ gap: 6 }}>
              {canAct && d.id !== meId && (
                <button
                  className="sm danger"
                  disabled={busy}
                  title={`Remove ${d.name} from the lobby`}
                  onClick={() => {
                    if (confirm(`Remove ${d.name} from the lobby?`)) onKick(d.id);
                  }}
                >
                  Remove
                </button>
              )}
              <span className="pickno">#{d.slot}</span>
            </span>
          </li>
        ))}
      </ul>

      {canAct && (
        <>
          {/* Saves on blur, so every board reloads the new year's pool before
              anyone presses Start. Start also carries whatever is in the box. */}
          <label className="field">
            Draft year — which ESPN season to draft from
            <input
              type="number" min={MIN_SEASON} max={maxSeason()} value={year}
              onChange={(e) => setYear(e.target.value)}
              onBlur={saveYear}
              onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
            />
          </label>
          {chosenYear === null && <div className="err">{seasonRangeMessage()}</div>}
        </>
      )}

      <div className="spread poolrow">
        <span className="note">
          {poolCount.toLocaleString()} undrafted players loaded for {room.season}
        </span>
        <button className="sm" disabled={poolBusy} onClick={onRefreshPool}>
          {poolBusy ? 'Refreshing…' : 'Refresh pool'}
        </button>
      </div>
      <p className="note" style={{ margin: 0 }}>
        The pool refreshes on its own every few minutes, so players taken in the
        real ESPN draft drop off before you start.
      </p>

      {error && <div className="err">{error}</div>}

      {canAct ? (
        <>
          <label className="field">
            Seconds per pick — {MIN_PICK_SECONDS}–{MAX_PICK_SECONDS} (autopick takes over at zero)
            <input
              type="number" min={MIN_PICK_SECONDS} max={MAX_PICK_SECONDS} value={secs}
              onChange={(e) => setSecs(Number(e.target.value))}
            />
          </label>

          {/* Test mode is offered only at exactly one drafter, and the server
              checks the same thing - a real draft night where one person has
              joined so far must still say "need 2", never quietly add robots. */}
          {solo && (
            <>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={testMode}
                  onChange={(e) => setTestMode(e.target.checked)}
                />
                Test draft — add {BOT_COUNT} robots and try it solo
              </label>
              {testMode && (
                <p className="note" style={{ margin: 0 }}>
                  Robots pick when the ordinary clock runs out, so the timer
                  above sets the pace for everyone — including you. Around
                  15–20s is quick without being unusable. Results are tagged
                  TEST and can be deleted later.
                </p>
              )}
            </>
          )}

          <button
            className="primary"
            disabled={busy || !enough || chosenYear === null}
            onClick={() => {
              if (chosenYear !== null) onStart(secs, testMode && solo, chosenYear);
            }}
          >
            {enough
              ? testMode && solo ? `Start ${chosenYear ?? ''} test draft` : `Start ${chosenYear ?? ''} draft`
              : 'Need at least 2 drafters'}
          </button>
          <p className="note" style={{ margin: 0 }}>
            Anyone here can start or reset — whoever presses Start runs the
            draft, and for 30 seconds afterwards anyone can put it back.
          </p>

          {alerts === 'default' && (
            <button className="sm" onClick={askAlerts}>
              🔔 Alert me when it is my turn
            </button>
          )}
          {alerts === 'denied' && (
            <p className="note" style={{ margin: 0 }}>
              Turn alerts are blocked in this browser — the tab title still
              changes to ⏰ YOUR PICK when you are on the clock.
            </p>
          )}
        </>
      ) : (
        <p className="note">Watching the lobby. Join to take a seat.</p>
      )}

    </div>
  );
}
