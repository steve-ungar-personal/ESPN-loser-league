'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Player, PublicRoom } from '@/lib/types';
import { countRoster, emptyCounts, ROSTER_SIZE, COMMISSIONER_IDLE_MS } from '@/lib/roster';
import { resolveViewer } from '@/lib/viewer';
import JoinScreen from '@/components/JoinScreen';
import Lobby from '@/components/Lobby';
import RosterPanel from '@/components/RosterPanel';
import TeamsPanel from '@/components/TeamsPanel';
import PlayerTable from '@/components/PlayerTable';

const IDENTITY_KEY = 'jpll-identity-v1';
/** A watcher holds no token and is never written to the room - no seat, no
    phantom picks - so the choice lives here rather than on the server. */
const WATCH_KEY = 'jpll-watch-v1';
const POLL_MS = 2000;
/** Lobby and finished drafts do not need a 2s heartbeat. */
const IDLE_POLL_MS = 10000;
/** A backgrounded tab during a live draft. Slow, but not stopped. */
const HIDDEN_POLL_MS = 10000;
/** How often the lobby re-pulls the ESPN pool while waiting to start. */
const POOL_REFRESH_MS = 5 * 60 * 1000;
const BASE_TITLE = 'Juan Pena Memorial Loser League';

type Identity = { token: string; id: string; name: string; slot: number };

function loadIdentity(): Identity | null {
  try {
    const raw = localStorage.getItem(IDENTITY_KEY);
    return raw ? (JSON.parse(raw) as Identity) : null;
  } catch {
    return null;
  }
}

function loadWatch(): string | null {
  try {
    return localStorage.getItem(WATCH_KEY);
  } catch {
    return null;
  }
}

export default function Page() {
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [watch, setWatch] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [players, setPlayers] = useState<Player[]>([]);
  const [room, setRoom] = useState<PublicRoom | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const [poolBusy, setPoolBusy] = useState(false);
  const [hidden, setHidden] = useState(false);

  // Server clock minus browser clock, so the countdown can't be gamed or drift.
  const skew = useRef(0);

  useEffect(() => {
    setIdentity(loadIdentity());
    setWatch(loadWatch());
    setReady(true);
  }, []);

  // The season whose pool the board should hold. A reply for any other year -
  // one still in flight when the lobby switched - is dropped, never shown.
  const wantSeason = useRef<number | null>(null);

  const loadPlayers = useCallback(async (season: number, force = false) => {
    wantSeason.current = season;
    setPoolBusy(true);
    try {
      const res = await fetch(
        `/api/players?season=${season}` + (force ? '&refresh=1' : ''),
        { cache: 'no-store' }
      );
      const d = await res.json();
      if (wantSeason.current !== season) return;
      if (d.error) setError(d.error);
      else setPlayers(d.players ?? []);
    } catch (e) {
      if (wantSeason.current === season) setError(String(e));
    } finally {
      if (wantSeason.current === season) setPoolBusy(false);
    }
  }, []);

  // The pool follows the room's season, so a year changed in anyone's lobby
  // reloads every board. Cleared first: a count from the old year would lie.
  const roomSeason = room?.season ?? null;
  useEffect(() => {
    if (roomSeason === null) return;
    setPlayers([]);
    loadPlayers(roomSeason);
  }, [roomSeason, loadPlayers]);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/state', {
        headers: identity ? { 'x-draft-token': identity.token } : {},
        cache: 'no-store',
      });
      const data = await res.json();
      if (data.room) {
        skew.current = data.room.serverNow - Date.now();
        setRoom(data.room);
      }
    } catch {
      // A dropped poll is not worth showing; the next one in 2s will recover.
    }
  }, [identity]);

  const roomStatus = room?.status ?? 'lobby';

  // The ESPN draft may finish while people sit in the lobby. Re-pull the pool
  // periodically so the board is current by the time anyone hits Start -
  // otherwise a tab opened beforehand would draft against a stale list.
  useEffect(() => {
    if (roomStatus !== 'lobby' || roomSeason === null) return;
    const t = setInterval(() => {
      if (!document.hidden) loadPlayers(roomSeason);
    }, POOL_REFRESH_MS);
    return () => clearInterval(t);
  }, [roomStatus, roomSeason, loadPlayers]);

  useEffect(() => {
    const on = () => setHidden(document.hidden);
    on();
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);

  // Poll fast while a draft is live, slowly in the lobby, and not at all once
  // it is done - the state can no longer change on its own.
  //
  // A HIDDEN tab keeps a slow heartbeat, but only during a live draft. It used
  // to stop entirely, which meant the drafter who switched apps to read a text
  // got no clock, no state and no notice - and was then auto-drafted. In the
  // lobby a hidden tab still stops: there is nothing to miss.
  useEffect(() => {
    if (roomStatus === 'complete') return;
    if (hidden && roomStatus !== 'active') return;

    const period = hidden
      ? HIDDEN_POLL_MS
      : roomStatus === 'active'
        ? POLL_MS
        : IDLE_POLL_MS;

    refresh();
    const timer = setInterval(refresh, period);
    return () => clearInterval(timer);
  }, [refresh, roomStatus, hidden]);

  // Drives the visible countdown once per second.
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const byId = useMemo(() => new Map(players.map((p) => [p.id, p])), [players]);

  const takenIds = useMemo(
    () => new Set((room?.picks ?? []).map((p) => p.playerId)),
    [room]
  );

  const available = useMemo(
    () => players.filter((p) => !takenIds.has(p.id)),
    [players, takenIds]
  );

  // Whose team is on screen. A watcher mirrors somebody else's view, so every
  // panel keys off this rather than off the identity directly.
  const viewer = useMemo(
    () => resolveViewer(identity?.id ?? null, watch, room?.drafters.map((d) => d.id) ?? []),
    [identity, watch, room]
  );
  const viewId = viewer.viewId;
  const viewDrafter = useMemo(
    () => room?.drafters.find((d) => d.id === viewId) ?? null,
    [room, viewId]
  );

  const myPicks = useMemo(
    () => (room && viewId ? room.picks.filter((p) => p.drafterId === viewId) : []),
    [room, viewId]
  );

  const myCounts = useMemo(
    () => (room && viewId ? countRoster(room.picks, viewId, byId) : emptyCounts()),
    [room, viewId, byId]
  );

  const secondsLeft = useMemo(() => {
    void tick;
    if (!room?.deadline) return null;
    return Math.max(0, Math.ceil((room.deadline - (Date.now() + skew.current)) / 1000));
  }, [room, tick]);

  // Opening grace period: the draft is live but nobody is on a running clock
  // yet, so every browser has time to catch up.
  const startingIn = useMemo(() => {
    void tick;
    if (!room?.startsAt) return 0;
    return Math.max(0, Math.ceil((room.startsAt - (Date.now() + skew.current)) / 1000));
  }, [room, tick]);
  const counting = startingIn > 0;

  const onTheClock =
    !!room && !!viewId && room.status === 'active' && room.onClockDrafterId === viewId;
  // Nobody drafts while paused, or during the opening grace period.
  const isMyTurn = onTheClock && !room?.paused && !counting;
  // A watcher mirroring the drafter on the clock must never get a live Draft
  // button: isMyTurn alone is not enough, since it is true for them too.
  const canDraft = !!identity && isMyTurn;

  // Turn alerts. The title change is the part that has to carry this: hidden
  // tabs are exactly the case it exists for, and notification permission is
  // often denied (and on iOS needs the site installed to the home screen).
  const wasMyTurn = useRef(false);
  useEffect(() => {
    if (!canDraft) {
      wasMyTurn.current = false;
      document.title = BASE_TITLE;
      return;
    }
    document.title = '⏰ YOUR PICK';
    if (wasMyTurn.current) return; // fire once per turn, on the edge
    wasMyTurn.current = true;
    try {
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification('You are on the clock', {
          body: 'Juan Pena Memorial Loser League',
          tag: 'jpll-turn',
        });
      }
    } catch {
      // Notifications are a nicety; never let one break the draft board.
    }
  }, [canDraft]);

  useEffect(() => () => { document.title = BASE_TITLE; }, []);

  // A rejection describes the moment it happened. Once the board has moved on
  // - a pick landed, or the clock came round to you - "It is not your turn"
  // is stale, and leaving it up next to "You are on the clock" reads as the
  // board contradicting itself.
  const picksMade = room?.picks.length ?? 0;
  useEffect(() => {
    setError(null);
  }, [picksMade, canDraft]);

  // Clock box colour: plain when it is not your pick or the draft has not
  // started ticking, then green -> yellow -> red as your own clock runs down.
  const urgency =
    !isMyTurn || secondsLeft === null
      ? ''
      : secondsLeft > 10
        ? 'mine-ok'
        : secondsLeft >= 6
          ? 'mine-warn'
          : 'mine-danger';

  async function post(url: string, payload: Record<string, unknown>) {
    setError(null);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? 'Request failed');
    return data;
  }

  /** Wraps the busy flag and error reporting every admin action needs. */
  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function join(name: string, slot: number) {
    setBusy(true);
    try {
      const data = await post('/api/join', { name, slot });
      const next: Identity = {
        token: data.token,
        id: data.me.id,
        name: data.me.name,
        slot: data.me.slot,
      };
      localStorage.setItem(IDENTITY_KEY, JSON.stringify(next));
      localStorage.removeItem(WATCH_KEY);
      setWatch(null);
      setIdentity(next);
      setRoom(data.room);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function startWatching(drafterId: string) {
    // A seat this room no longer has is worth forgetting here: it is what the
    // browser would otherwise keep claiming to be, and every admin button
    // reads from it.
    const stale = !!identity && !viewer.known;
    try {
      localStorage.setItem(WATCH_KEY, drafterId);
      if (stale) localStorage.removeItem(IDENTITY_KEY);
    } catch {
      // Private mode: watching still works for this tab, just not next time.
    }
    if (stale) setIdentity(null);
    setWatch(drafterId);
    setError(null);
  }

  function stopWatching() {
    try {
      localStorage.removeItem(WATCH_KEY);
    } catch {
      // Nothing to clean up if storage is unavailable.
    }
    setWatch(null);
  }

  const start = (pickSeconds: number, testMode: boolean, season: number) =>
    act(async () => {
      if (!identity) return;
      const data = await post('/api/start', {
        token: identity.token,
        pickSeconds,
        testMode,
        season,
      });
      setRoom(data.room);
    });

  /** Deliberately not behind act()'s busy flag: the year box saves on blur,
      usually on the way to Start, and a disabled Start would eat that click. */
  async function changeSeason(season: number) {
    if (!identity) return;
    try {
      const data = await post('/api/season', { token: identity.token, season });
      setRoom(data.room);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function draft(playerId: number) {
    if (!identity) return;
    setBusyId(playerId);
    try {
      const data = await post('/api/pick', { token: identity.token, playerId });
      setRoom(data.room);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      refresh();
    } finally {
      setBusyId(null);
    }
  }

  const togglePause = (next: boolean) =>
    act(async () => {
      if (!identity) return;
      const data = await post('/api/pause', { token: identity.token, paused: next });
      setRoom(data.room);
    });

  const undo = () =>
    act(async () => {
      if (!identity) return;
      const data = await post('/api/undo', { token: identity.token });
      setRoom(data.room);
    });

  const unstart = () =>
    act(async () => {
      if (!identity) return;
      const data = await post('/api/unstart', { token: identity.token });
      setRoom(data.room);
    });

  const takeOver = () =>
    act(async () => {
      if (!identity) return;
      const data = await post('/api/commissioner', { token: identity.token, claim: true });
      setRoom(data.room);
    });

  const makeCommissioner = (drafterId: string) =>
    act(async () => {
      if (!identity) return;
      const data = await post('/api/commissioner', { token: identity.token, drafterId });
      setRoom(data.room);
    });

  const kick = (drafterId: string) =>
    act(async () => {
      if (!identity) return;
      const data = await post('/api/leave', { token: identity.token, drafterId });
      setRoom(data.room);
    });

  const saveResults = () =>
    act(async () => {
      if (!identity) return;
      const label = prompt('Name these results', `${room?.season ?? new Date().getFullYear()} season`);
      if (label === null) return;
      await post('/api/drafts', { token: identity.token, label });
      setError(null);
      alert('Saved. Find it under "Saved drafts".');
    });

  async function reset(clearDrafters: boolean) {
    if (!identity) return;
    const msg = clearDrafters
      ? 'Wipe all picks AND remove every drafter?'
      : 'Wipe all picks and go back to the lobby?';
    if (!confirm(msg)) return;
    try {
      const data = await post('/api/reset', { token: identity.token, clearDrafters });
      setRoom(data.room);
      if (clearDrafters) {
        localStorage.removeItem(IDENTITY_KEY);
        setIdentity(null);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  /**
   * Closes out a finished draft - open to anyone, seated or watching or
   * neither, so next year never depends on the commissioner's browser. The
   * server archives the draft before clearing it, drafters included, so
   * every seat here is gone afterwards.
   */
  function startOver() {
    if (!room) return;
    const msg = `Exit to the lobby? The ${room.season} results are already saved ` +
      'under "Saved drafts", and the board clears for everyone.';
    if (!confirm(msg)) return;
    act(async () => {
      const data = await post('/api/reset', { token: identity?.token, clearDrafters: true });
      localStorage.removeItem(IDENTITY_KEY);
      localStorage.removeItem(WATCH_KEY);
      setIdentity(null);
      setWatch(null);
      setRoom(data.room);
    });
  }

  /** Actually leaves now: the seat is released, not just forgotten locally. */
  async function leave() {
    if (identity) {
      try {
        await post('/api/leave', { token: identity.token });
      } catch (e) {
        // A seat that could not be released is worth saying so - otherwise
        // rejoining under the same name fails with no explanation.
        setError(e instanceof Error ? e.message : String(e));
        return;
      }
    }
    localStorage.removeItem(IDENTITY_KEY);
    setIdentity(null);
    refresh();
  }

  if (!ready) return <div className="wrap"><p className="note">Loading…</p></div>;

  // The room forgot us (reset with drafters cleared, or a stale browser).
  const known = viewer.known;
  // A watcher bypasses the join screen entirely - but falls back to it if the
  // drafter they were bound to is gone, rather than crashing on a missing id.
  const watching = viewer.watching;

  if (!watching && (!identity || (room && !known))) {
    return (
      <div className="wrap">
        <JoinScreen
          room={room}
          onJoin={join}
          onWatch={startWatching}
          onStartOver={startOver}
          busy={busy}
          error={error}
        />
      </div>
    );
  }

  if (!room) return <div className="wrap"><p className="note">Loading draft…</p></div>;

  if (room.status === 'lobby') {
    return (
      <div className="wrap">
        <Lobby
          room={room}
          meId={identity?.id ?? null}
          onStart={start}
          onKick={kick}
          onSeason={changeSeason}
          busy={busy}
          error={error}
          poolCount={players.length}
          poolBusy={poolBusy}
          onRefreshPool={() => { loadPlayers(room.season, true); }}
        />
        <p className="note" style={{ textAlign: 'center' }}>
          {identity ? (
            <button className="sm" onClick={leave}>Leave / change name</button>
          ) : (
            <button className="sm" onClick={stopWatching}>Stop watching</button>
          )}{' '}
          <a className="dl" href="/drafts">Saved drafts</a>
        </p>
      </div>
    );
  }

  const onClock = room.drafters.find((d) => d.id === room.onClockDrafterId);
  const isCommish = !!identity && room.commissionerId === identity.id;
  const done = room.status === 'complete';
  const boss = room.drafters.find((d) => d.id === room.commissionerId);
  // Same rule the server applies, so the button only shows when it would work.
  const bossStale =
    !!identity &&
    !isCommish &&
    (!boss || room.serverNow - (boss.lastSeenAt ?? 0) > COMMISSIONER_IDLE_MS);
  const inGrace = counting && !!identity;

  return (
    <div className="wrap stack">
      <div className="topbar">
        <div className="brand">
          <h1>
            Juan Pena Memorial Loser League
            {room.test && <span className="testtag">TEST DRAFT</span>}
          </h1>
          <p className="note" style={{ margin: 0 }}>
            {room.season} draft ·{' '}
            {watching ? (
              <>
                Watching <strong>{viewDrafter?.name ?? '—'}</strong> · pick #
                {viewDrafter?.slot ?? '—'}
              </>
            ) : (
              <>
                {identity?.name} · pick #{identity?.slot}
              </>
            )}{' '}
            · {available.length} available
          </p>
        </div>

        <div className={room.paused ? 'clockbox pausedbox' : counting ? 'clockbox startingbox' : urgency ? `clockbox ${urgency}` : 'clockbox'}>
          {done ? (
            <strong>Draft complete — {room.picks.length} picks made.</strong>
          ) : (
            <>
              <div className="clockmeta">
                <div className="note">
                  R{room.currentRound}/{ROSTER_SIZE} · pick {room.currentPickInRound}/
                  {room.drafters.length} · overall {room.picks.length + 1}/{room.totalPicks}
                </div>
                {/* Deliberately the same line whether paused or not: the
                    readout beside it and the border already say PAUSED, and
                    swapping this text too made the whole top bar jump on
                    every pause and again on every unpause. */}
                <strong className="onclockname">
                  {counting
                    ? `Get ready — ${onClock?.name ?? '—'} picks first`
                    : canDraft
                      ? 'You are on the clock'
                      : `On the clock: ${onClock?.name ?? '—'}`}
                </strong>
              </div>
              <div
                className={
                  room.paused
                    ? 'clock paused'
                    : counting
                      ? 'clock starting'
                    : secondsLeft !== null && secondsLeft <= 10
                      ? 'clock low'
                      : 'clock'
                }
              >
                {room.paused
                  ? 'PAUSED'
                  : counting
                    ? `0:${String(startingIn).padStart(2, '0')}`
                    : secondsLeft === null
                    ? '—'
                    : `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`}
              </div>
            </>
          )}
        </div>

        <div className="row adminrow">
          {/* The 30-second undo on Start, open to any drafter: inside the
              grace the draft is live but provably has no picks. */}
          {inGrace && (
            <button className="sm" disabled={busy} onClick={unstart}>
              ↩ Not yet — back to lobby
            </button>
          )}
          {bossStale && (
            <button className="sm primary" disabled={busy} onClick={takeOver}>
              Take over as commissioner
            </button>
          )}
          {isCommish && (
            <>
              {/* Undo sits BEFORE Pause and is always rendered once there are
                  picks, greyed until the clock is stopped. Appearing only
                  while paused made the row grow and carried Pause off to the
                  left, so the button moved out from under the cursor on the
                  way to unpausing. */}
              {room.picks.length > 0 && (
                <button
                  className="sm"
                  disabled={busy || !(room.paused || done)}
                  onClick={undo}
                  title={
                    room.paused || done
                      ? 'Removes one pick per press. The clock stays stopped until you unpause.'
                      : 'Pause the draft first, then undo removes one pick per press.'
                  }
                >
                  ↶ Undo {lastPickLabel(room, byId)}
                </button>
              )}
              {done && (
                <button className="sm" disabled={busy} onClick={saveResults}>
                  ✎ Rename results
                </button>
              )}
              {/* Last, so the right edge anchors it: whatever appears beside
                  it grows leftwards and this stays under the cursor. */}
              {room.status === 'active' && (
                <button
                  className={room.paused ? 'sm primary pausebtn' : 'sm pausebtn'}
                  disabled={busy}
                  onClick={() => togglePause(!room.paused)}
                >
                  {room.paused ? '▶ Unpause' : '❚❚ Pause'}
                </button>
              )}
            </>
          )}
          {watching && (
            <button className="sm" onClick={stopWatching}>Stop watching</button>
          )}
        </div>
      </div>

      {error && <div className="err">{error}</div>}

      {/* Handing the role over deliberately. Only meaningful once the draft is
          running: in the lobby nobody holds it and everyone has every button. */}
      {isCommish && room.drafters.filter((d) => !d.bot && d.id !== identity?.id).length > 0 && (
        <details>
          <summary className="note">You are the commissioner — hand it over</summary>
          <div className="row" style={{ marginTop: 8 }}>
            {room.drafters
              .filter((d) => !d.bot && d.id !== identity?.id)
              .map((d) => (
                <button
                  key={d.id}
                  className="sm"
                  disabled={busy}
                  onClick={() => makeCommissioner(d.id)}
                >
                  Make {d.name} commissioner
                </button>
              ))}
          </div>
        </details>
      )}

      {/* Everyone gets the downloads, not just the commissioner. */}
      {done && (
        <div className="panel donepanel">
          <div>
            <h2 style={{ margin: 0 }}>{room.season} draft results</h2>
            <p className="note" style={{ margin: '4px 0 0' }}>
              Saved automatically{room.archive ? ` as “${room.archive.label}”` : ''} — these
              links work any time, for everyone.
            </p>
          </div>
          <div className="row exports">
            <a className="dl primary-dl" href="/api/export?format=rosters">
              ⬇ Rosters CSV
            </a>
            <a className="dl" href="/api/export?format=picks">⬇ Picks CSV</a>
            <a className="dl" href="/api/export?format=json" target="_blank" rel="noreferrer">
              View JSON
            </a>
            <a className="dl" href="/drafts">Saved drafts</a>
            <button className="sm" disabled={busy} onClick={startOver}>
              Exit to lobby
            </button>
          </div>
        </div>
      )}

      <div className="board">
        <div className="stack sidebar">
          <div className="sidecols">
            <RosterPanel
              title={watching ? `${viewDrafter?.name ?? 'Team'}'s roster` : 'Your roster'}
              picks={myPicks}
              byId={byId}
              counts={myCounts}
            />
            <TeamsPanel
              drafters={room.drafters}
              picks={room.picks}
              byId={byId}
              onClockDrafterId={room.onClockDrafterId}
              meId={viewId}
              commissionerId={room.commissionerId}
            />
          </div>

          <div className="panel">
            <h2>Recent picks</h2>
            {room.picks.length === 0 ? (
              <p className="note" style={{ margin: 0 }}>Nothing drafted yet.</p>
            ) : (
              <ul className="picks scroll5">
                {[...room.picks].reverse().map((p) => {
                  const pl = byId.get(p.playerId);
                  const who = room.drafters.find((d) => d.id === p.drafterId);
                  return (
                    <li key={p.overall}>
                      <span>
                        <span className="pickno">{p.round}.{String(p.slot).padStart(2, '0')}</span>{' '}
                        {pl ? <span className={`pos ${pl.pos}`}>{pl.pos}</span> : null}{' '}
                        {pl?.name ?? `#${p.playerId}`}
                        {pl?.proTeam && <span className="note"> {pl.proTeam}</span>}
                        {p.auto && <span className="note"> · auto</span>}
                      </span>
                      <span className="note">{who?.name ?? '—'}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        <PlayerTable
          season={room.season}
          players={available}
          counts={myCounts}
          isMyTurn={canDraft && !done}
          onDraft={draft}
          busyId={busyId}
        />
      </div>

      {/* Kept well away from Pause. These wipe the draft, and sitting next to
          the button the commissioner reaches for mid-draft they were one
          mis-click from taking the whole thing down. */}
      {isCommish && !done && (
        <div className="row resetrow">
          <button className="sm danger" onClick={() => reset(false)}>Reset picks</button>
          <button className="sm danger" onClick={() => reset(true)}>Reset all</button>
        </div>
      )}
    </div>
  );
}

/** Labels the Undo button with what it will actually remove. */
function lastPickLabel(room: PublicRoom, byId: Map<number, Player>): string {
  const p = room.picks[room.picks.length - 1];
  if (!p) return '';
  const pl = byId.get(p.playerId);
  const who = room.drafters.find((d) => d.id === p.drafterId);
  return `${p.round}.${String(p.slot).padStart(2, '0')} ${pl?.name ?? `#${p.playerId}`}` +
    (who ? ` (${who.name})` : '');
}
