# Next version — deferred work

Nothing here was changed before the 2026-09-03 draft, deliberately. These are
notes for afterwards.

> **Status: all of items 1-9 are now built.** The notes are kept because the
> reasoning — especially each "watch out for" — is why the code looks the way
> it does. Read them as the design record, not as a to-do list.
>
> **One thing changed during the build, and it matters.** Item 6 says archives
> must snapshot the resolved player rows rather than bare ids. That is right,
> but the snapshot cannot be taken *at archive time*, which is what the sketch
> implies. `getPlayers()` returns ESPN **free agents only**, so a player leaves
> the pool the moment ESPN drafts them — and an archive written any later can
> no longer resolve them. Measured on a real room: archiving a finished 27-pick
> draft after the fact recovered **1 player out of 27**, and its rosters CSV
> exported as a grid of blanks.
>
> So the snapshot is taken **at pick time**, in `applyPick`, into
> `room.playerSnapshot` — the one moment the player is guaranteed present.
> `toPublicRoom` strips it, so the 2s poll payload does not grow at all; only
> the stored room does. `src/lib/draft.test.ts` pins both halves.

## 1. Better admin control — in the app, not in config

**The problem.** The commissioner is whoever joins the room first
(`src/app/api/join/route.ts` — `if (!room.commissionerId) room.commissionerId = drafter.id`).
That hands control to whoever happens to open the link first, not to whoever
runs the league. It happened for real on 2026-09-02: Mike joined before Juan and
became commissioner, and Juan then had no way to reset.

There is currently **no recovery path in the app**. Reset, pause/unpause and the
admin row are all gated on `commissionerId`, so a non-commissioner is simply
stuck.

**The workaround used on 2026-09-02** (works, but needs credentials): delete the
`jpll:room` key in the Upstash database. A missing key reads back as a fresh
empty lobby, which clears the whole room. Reachable via Vercel → Storage →
`upstash-kv-green-fountain` → Data Browser, or via the REST API with
`KV_REST_API_URL` / `KV_REST_API_TOKEN`. Deleting `jpll:ver` too is optional and
harmless.

**Decided: no env-var or config solution.** An `ADMIN_SECRET` override, or
naming the commissioner in an env var, would work but means a redeploy and a
Vercel login on draft night — exactly the thing that failed on 2026-09-02.
Everything below has to be doable from a phone, in the app, by whoever is in the
room. Do not re-propose the env-var route.

**Three things are needed. The first one alone would have prevented
2026-09-02, and it is the answer to "assign the commissioner without copying a
cookie": stop having a commissioner until there is something to commission.**

### 1a. Nobody owns the lobby

**The proposal: there is no commissioner while `status === 'lobby'`.** Drop the
line in `/api/join` that hands the role to the first arrival, and open every
lobby-only action to any drafter in the room:

- **Start** — any drafter may press it, and pressing it is what *assigns* the
  role: `/api/start` sets `r.commissionerId = me.id`. Whoever says "right,
  we're going" is in practice the person running the league.
- **Reset** — any drafter, while in the lobby. There is nothing to destroy; a
  lobby has no picks. This is the exact button Juan could not press on
  2026-09-02.
- **Remove a drafter** — any drafter, lobby only. Item 3 needs that removal
  endpoint regardless; this is the same route with somebody else's id.

**Why this is enough.** The 2026-09-02 failure was entirely a *lobby* failure.
Mike joined first and the room needed clearing before a single pick had been
made. Every gate that mattered that night was guarding an empty room.

**Plus a 30-second undo on Start.** `/api/start` already sets
`startsAt = now + START_DELAY_SECONDS` (30s) and `applyPick` already refuses
every pick until it passes — so for those 30 seconds the draft is live but
provably empty. Let **any** drafter press "Not yet — back to the lobby" while
`Date.now() < startsAt`: status back to `'lobby'`, `startsAt` / `deadline` /
`startedAt` / `commissionerId` nulled, `drafters` untouched. A premature start,
or one with the wrong timer, is undone by anyone, inside a window the code
already provides, before any state exists worth protecting. After the grace
lapses the role is real and 1b/1c govern.

**What it costs.** Any drafter can start the draft. On a group text with eight
friends that is a social problem with a 30-second undo, not a security one —
and the alternative is what actually happened, which was that the league could
not run at all.

**Why not a code or a PIN.** Both are the obvious alternatives and both are
worse here:

- A **claim code** generated when the room is created and shown once is still a
  bearer secret somebody has to have kept. That is the cookie problem with one
  extra indirection — and on 2026-09-02 nobody would have had it.
- A **commissioner-set PIN** is genuinely useful for exactly one case: the
  commissioner's phone died mid-draft and they want the role back on another
  device. 1c covers that case with no new secret, no new field and no new
  screen. Keep the PIN in reserve; do not build it first.

Neither is needed for the lobby, which is where the problem actually was.

### 1b. Hand the role over deliberately

`POST /api/commissioner` with the current commissioner's token and a target
drafter id; sets `room.commissionerId` and returns the room. UI is a "Make
commissioner" action next to each other name, in the lobby drafter list and in
the in-draft admin row. Cheap, and it covers the ordinary case of the wrong
person having joined first.

### 1c. Take the role over when the commissioner is gone

The hard case: the commissioner has vanished and nobody can start, pause, reset
or transfer. This needs a path that does **not** depend on the commissioner
acting.

**Recommended: claim after an idle timeout.** Stamp `lastSeenAt` on each
drafter, and let any drafter claim the commissioner role once the current one
has gone quiet for, say, 60 seconds.

Presence is nearly free here. `/api/state` **already** calls `store.update()` on
every poll to run `runAutopickIfExpired`, and both stores persist
unconditionally on update — so setting `me.lastSeenAt = now` inside that same
mutation adds no extra round trip and no extra CAS contention. It is one line in
a write that already happens on every poll.

- Show it: "Commissioner (Mike) hasn't been seen for 1m — **Take over**".
- Reassign, don't duplicate: the claim sets `commissionerId` to the claimer, and
  the old commissioner loses the admin row on their next poll.
- Once claimed, **reset works normally**. The existing `clearDrafters` reset
  already wipes drafters and nulls `commissionerId`, which is the "reset all"
  escape hatch — it just needs somebody authorised to press it, and 1a (in the
  lobby) and 1c (mid-draft) are what provide that.

**Fallback if the idle timeout proves flaky** (a commissioner whose phone
screen locks stops polling and looks "gone" while sitting right there): an
approval claim instead — a drafter requests the role, everyone else sees "Steve
wants to take over as commissioner", and it transfers once a majority of the
others approve. No timing assumptions, but noticeably more UI and more state
(`room.claim = { byId, approvals[] }`).

Watch out for:

- **Trust model.** Any drafter can take over once the timeout passes. For a
  friends' league that is the point, not a hole — but make it visible in the
  lobby and the pick feed ("Steve took over as commissioner") so it is never
  silent.
- **The lobby has no fast poll.** Idle polling is `IDLE_POLL_MS` (10s), not 2s,
  so a 60s threshold is only six missed polls there. Pick the threshold against
  the slower cadence.
- **`document.hidden` stops polling entirely** (`src/app/page.tsx`), so a
  backgrounded tab reads as absent. Arguably correct — a backgrounded
  commissioner is not commissioning — but the timeout must be long enough not to
  fire on someone who glanced at a text message.

## 2. Undo for the commissioner — while paused, one pick at a time

Let the commissioner reverse the last pick — for a misclick, or an autopick that
fired while someone was reconnecting. Today the only remedy is Reset, which
destroys the entire draft.

**The shape, decided:** undo is available **only while the draft is paused**, and
pops exactly **one** pick per press. To walk back three picks the commissioner
pauses, presses Undo three times, then unpauses.

Gating on `paused` is what makes this safe, and it removes almost every hazard
the general version had. `/api/pause` already sets `r.deadline = null` when
pausing, and `runAutopickIfExpired` only fires on an *elapsed* deadline — so
while paused no clock is running and **autopick cannot re-take the player that
was just undone**. Unpause then hands out a fresh full clock
(`r.deadline = Date.now() + r.pickSeconds * 1000`) to whoever is now on the
clock, which is exactly what undo wants and is already written.

**Sketch:** `POST /api/undo`, commissioner-only, inside `store.update()`:

- refuses unless `r.paused === true`, with an error that says so ("Pause the
  draft before undoing a pick.") — that gate is the whole UX,
- refuses when `r.picks` is empty,
- pops the **last** entry from `r.picks` only, never an arbitrary one,
- clears `status: 'complete'` back to `'active'` if the draft had just finished.
  Note a completed draft cannot currently be paused at all — `/api/pause` throws
  unless `status === 'active'` — so either undo accepts `complete` without the
  pause gate, or pause is widened to allow it. This is the one loose end; decide
  it explicitly.
- leaves `deadline` null, because the draft is still paused. The clock comes back
  on unpause, from the existing code.

UI: an "Undo last pick" button in the admin row, enabled only while paused, and
labelled with what it will remove — "Undo 3.04 Bijan Robinson (Steve)" — so
repeated presses are never blind. Disable it at zero picks rather than hiding it.

Watch out for:

- **The atomic store.** Undo must go through `store.update()` like every other
  mutation, or it can race with an in-flight pick.
- **Overall numbering.** `pick.overall` is derived from `picks.length`, so
  popping the last element keeps numbering consistent — but only if undo always
  removes the *last* pick.
- **Repeated presses.** Each press is its own request; two fast clicks must not
  pop two picks when one was meant. Disable the button until the response lands
  (the existing `busy` pattern) and let the server be the authority.

Probably worth an `undoneBy` / audit note so it is visible in the pick feed that
a pick was reversed, rather than players silently reappearing.

## 3. "Leave / change name" does not actually leave

`leave()` in `src/app/page.tsx` only clears `localStorage` and the local
identity state:

```js
function leave() {
  localStorage.removeItem(IDENTITY_KEY);
  setIdentity(null);
}
```

There is **no removal endpoint at all** — nothing in `src/app/api/` ever takes a
drafter out of `room.drafters`. So the button does not do what it says.

**Why that is worse than it sounds.** The drafter stays in the room holding both
their **name** and their **slot**. The person who clicked Leave is then stranded:
rejoining with the same name fails ("That name is taken") and so does the same
slot ("Draft position N is taken"). They have to invent a new name and take a
different slot, while their abandoned entry still occupies a seat and still gets
picks made for it by autopick.

It also inflates the draft: `totalPicks = drafters * 7`, so a ghost drafter adds
seven picks nobody is making.

**Sketch of a fix:** `POST /api/leave` with the drafter's token, which:

- removes them from `room.drafters` **only while `status === 'lobby'`** —
  removing mid-draft would renumber slots and corrupt the snake order and any
  picks already made,
- reassigns `commissionerId` if the leaver held it (hand to the next drafter, or
  null it so the room is claimable again — ties into item 1),
- refuses once the draft is active, where the honest answer is a commissioner
  action instead (kick + redistribute, or just reset).

For mid-draft departures, the safer design is to leave the seat in place and let
autopick finish their roster, which is what already happens today by accident.

## 4. A watcher seat — pick a team and mirror it

**The problem.** There is no way to follow the draft without taking a seat in it.
`src/app/page.tsx` renders the join screen for anyone without an identity:

```js
if (!identity || (room && !known)) {
  return <JoinScreen ... />;
}
```

So someone who wants to watch — a drafter whose picks a proxy is making for
them, or anyone just railbirding — has to join. That is not a harmless
spectator: `totalPicks = drafters * 7`, so every watcher adds seven picks nobody
is making, and autopick dutifully fills their roster. Same failure mode as the
ghost drafter in item 3.

**The shape, decided.** On the lobby / join screen, alongside "Join draft", offer
**Watch** — with a picker for *which draft spot / team* to watch. Once the draft
starts, the watcher gets that team's page: their roster, their counts, their turn
indicator, the same board everyone else sees. A mirror of that drafter's view,
with **the Draft button never active**.

**What already works.** None of the read endpoints check the token, so the data
side needs no work at all:

- `/api/state` reads `x-draft-token` only to resolve `meId`, and returns
  `toPublicRoom(room)` to any caller. Drafter tokens are already stripped by
  `PublicRoom`.
- `/api/export?format=json` and `/api/players` are unauthenticated too.

That means `curl` against a live draft already works, and this is purely a
missing UI, not a missing capability.

**Sketch:**

- A watcher has **no identity and no token** — nothing is written to the room, so
  no seat and no phantom picks. Store the choice locally instead, e.g.
  `jpll-watch-v1 = { drafterId }`, parallel to `jpll-identity-v1`.
- `JoinScreen` grows a "Watch instead" section listing the drafters in the lobby;
  picking one sets the watch target. It already renders that list ("In the lobby
  (N)"), so the data is on screen already.
- In `src/app/page.tsx`, introduce `viewId = identity?.id ?? watch?.drafterId` and
  feed the existing memos from it. `myPicks`, `myCounts` and `onTheClock` all key
  off `identity.id` today and otherwise need no change — the panel title becomes
  "Steve's roster" instead of "Your roster".
- Add `canDraft = !!identity && isMyTurn` and pass **that** to `PlayerTable`.
  `isMyTurn` alone is not enough: a watcher mirroring the drafter who is on the
  clock would otherwise see a live Draft button.
- Hide the commissioner admin row, Start, pause and reset for a watcher. They all
  post a `token` the watcher does not have, so they would fail anyway, but they
  should not be visible.
- Let the watcher **switch teams** without reloading, and re-pick after the draft
  starts: a small drafter selector above the roster panel.
- `known` currently forces the join screen for anyone the room does not recognise
  (`!!identity && room.drafters.some(...)`). A watcher must bypass that branch
  entirely, not fall into it.

Watch out for:

- **Slots renumber at start.** The join screen already warns: "if only 3 people
  join at positions 1, 5 and 9, they become 1, 2 and 3". So a watcher who picks a
  bare *spot number* before the draft starts may end up watching a different team.
  Bind the watch to the **drafter id**, which is stable, and show the name; use
  spot numbers as a label only, never as the stored key.
- **Watching an empty spot.** Before everyone has joined there may be no drafter
  to bind to. Either restrict the picker to drafters already in the lobby (the
  simple answer), or allow "spot 5, whoever that turns out to be" and resolve it
  at start — the first is much less code.
- **The room forgetting the target.** A reset with `clearDrafters` wipes the
  drafter the watcher is bound to. Fall back to the picker rather than crashing on
  a missing id.
- **Polling still costs.** A watch tab polls `/api/state` on the same 2s cadence
  as a drafter, so watchers scale invocations the same way — the existing
  `document.hidden` and `status === 'complete'` gates cover it, but do not add a
  watch page that polls harder.
- **Autopick fires from any poll.** A watcher's poll can trigger someone else's
  lapsed autopick, because `/api/state` runs `runAutopickIfExpired` for every
  caller. That is the existing design and is arguably a feature (a watcher keeps
  the draft from stalling), but it means a "read-only" page is not side-effect
  free.

**The workaround until then** (used to follow a proxy-drafted team): identity is
just a JSON blob in `localStorage` under `jpll-identity-v1`, and every write route
authenticates on its `token` alone. Copy that blob into a second browser and both
devices are the same drafter — one person clicks, the other watches live and can
take a pick themselves. The server turn lock means a double-click race just 409s
the loser. No extra seat, no phantom picks.

## 5. Show the NFL team on the drafted list

**The problem.** "Recent picks" in `src/app/page.tsx` renders each pick as round
and slot, position badge, player name, an optional `· auto` note, and the
drafter's name on the right — but not the player's pro team. So two players with
similar names, or a pick you half-remember, cannot be told apart at a glance.

`RosterPanel` already does it the other way and reads better for it:

```jsx
{pl.name} <span className="note">{pl.proTeam}</span>
```

**Sketch.** Add `{pl?.proTeam}` to the Recent picks `<li>`, styled as `note` the
way the roster does, e.g. after the player name. `Player.proTeam` is already on
every row in `byId`, so nothing new has to be fetched or stored.

Watch out for:

- **Line length.** The list already carries `round.slot`, the position badge, the
  name, the auto flag and the drafter name, inside `scroll5`. On a phone the extra
  token may need the pro team to sit under the name rather than beside it.
- **Missing players.** `byId.get(p.playerId)` can miss (the fallback today is
  `#${p.playerId}`), so the team has to be optional, not assumed.

Note: the drafter's own name is *already* on each row, so if what was wanted is
the fantasy team rather than the NFL team, the real gap is that a `Drafter` has
only a `name` — there is no separate team name anywhere in `src/lib/types.ts` —
and that would be a new field on join, not a display change.

## 6. Save each draft's results instead of overwriting them

**The problem.** There is exactly one room, and the next draft destroys the last
one. `/api/reset` does:

```js
r.picks = [];
r.status = 'lobby';
```

and `RedisStore` keeps everything under a single `jpll:room` key (`FileStore`
under one `.data/room.json`). So a completed draft survives only until somebody
presses Reset — and Reset is also the recovery button for a room that has gone
wrong, which means the destructive path and the "fix it" path are the same press.
The only copy of a past result is whatever someone happened to download from
`/api/export` at the time.

**Sketch.**

- **Auto-archive on reset.** In `/api/reset`, before clearing, if
  `r.picks.length > 0`, write the outgoing room to an archive. This is the
  important half: it makes the destructive button non-destructive, with no
  discipline required from anyone on draft night.
- **Manual "Save results".** A commissioner button once `status === 'complete'`,
  mainly so a draft can be *named* ("2026 season") rather than living under a
  timestamp.
- **Storage.** `DraftStore` is deliberately two methods (`read`, `update`), so
  this is a real interface change — add `archive(room, label)`, `listArchives()`
  and `readArchive(id)`, implemented in both `redisStore.ts` and `fileStore.ts`.
  Redis: `jpll:draft:<id>` per draft plus a `jpll:drafts` index. File: one JSON
  per draft under `.data/drafts/`.
- **Reading it back.** `/api/export` already produces picks CSV, rosters CSV and a
  full JSON dump; give it a `?draft=<id>` parameter that loads an archive instead
  of the live room, and add a small page listing past drafts with those three
  links each.

Watch out for:

- **The player pool is not archived, and this is the trap.** `/api/export`
  resolves every pick through `getPlayers()` — the *live* ESPN pool — at export
  time. Next season those ids mean different things or nothing at all, so an
  archive of `playerId`s alone exports as a list of blanks. The archive must
  **snapshot the resolved player rows** (name, pos, proTeam, bye, projections)
  next to the picks, and archived exports must read that snapshot rather than
  calling `getPlayers()`. Everything else here is plumbing; this is the part that
  decides whether the archive is worth anything in a year.
- **Tokens.** `Room.drafters` carries each drafter's `token`. Strip them on the
  way in — `/api/export` already does exactly this with
  `.map(({ token, ...rest }) => rest)` — so a token can never leak out of a past
  draft.
- **Reset with `clearDrafters`.** Same path, same archive, but the drafter names
  must be captured before they are wiped, or the archive has picks attributed to
  ids with no names.
- **Archiving must not break Reset.** Reset is the emergency button; if the
  archive write fails, the reset must still happen. Do the archive write outside
  the `store.update()` mutation, and let a failure log rather than throw.
- **Never store archives inside the room object.** `jpll:room` is read *and*
  rewritten on every `/api/state` poll, so anything kept in it costs its own
  size in bandwidth on every tick. A 10-team draft already moves ~223 MB of the
  10 GB monthly bandwidth polling an 11 KB room; folding a few past drafts into
  the same key would make each poll ~250 KB and exhaust the cap in one evening.
  Separate `jpll:draft:<id>` keys, read only on demand, cost nothing at rest.
- **Volume is one draft a year, plus testing.** That settles the capacity
  question: the free tier is not a constraint on archives at any horizon this
  league will reach. Size the feature for clarity, not for scale.
- **Size is not the constraint.** Measured against a real room
  (`.data/room.json`, 10 drafters): a full 70-pick room is ~11 KB compact, and a
  snapshot of the 70 drafted players adds ~13 KB at ~195 bytes a row — about
  **24 KB per archived draft**. The Upstash free tier holds 256 MB, so roughly
  **10,800 drafts** fit. Keep only the players actually drafted (at most
  `drafters * 7` rows), never the whole pool, and this stays true.
- **Commands are the real budget, and archiving barely touches it.** The free
  tier allows 500K commands a month. Every poll already costs 2 (an `mget` plus
  the CAS `eval`), so one 10-team draft burns ~21,000 — archiving adds 2 per
  draft plus a few when someone browses past results. Note the tier also caps
  you at **1 database**, so a separate archive DB is not an option on free;
  same instance, different keys.

## 7. Solo test mode — one human, three robots

**The problem.** Trying the app end to end needs a second person, or
`scripts/sim-draft.mjs` and a terminal. `/api/start` refuses
`drafters.length < 2`. There is no way to click through a real draft alone — on
a phone, the week before, just to confirm the thing works.

**The shape, decided.** With exactly one drafter in the lobby, offer a **Test
draft** option. Starting in that mode creates three robot drafters and marks
the room as a test.

**Decided: no separate robot clock.** The robots pick on the ordinary pick
timer, exactly like a human who has wandered off. `runAutopickIfExpired`
already makes a legal, roster-aware, best-available pick for whoever's deadline
has lapsed, and any `/api/state` poll drives it — so a robot is simply a
drafter nobody is clicking for. **Not one line of clock logic changes.** An
earlier version of this note proposed a 5-second bot timer; it is not worth the
code, and the next paragraph is why.

**Speed comes from the timer that already exists.** The lobby's seconds-per-pick
input already goes down to `MIN_PICK_SECONDS` (5). Start a test draft at 5s and
the 21 robot picks are done in under two minutes; start it at 90s and you get a
realistic-feeling draft you can walk away from. That is a better control than a
hardcoded bot constant — it is the commissioner's choice each time, and it is
already built and already validated.

**Sketch:**

- `Drafter` grows `bot?: true`; `Room` grows `test?: true`. Both optional, so a
  room already sitting in Upstash deserializes unchanged — `asRoom` in
  `redisStore.ts` casts raw JSON straight to `Room` with no migration step.
  Note `bot` is purely for display and cleanup: no pick path ever reads it.
- `/api/start` accepts `testMode?: boolean`. **Gate it hard:** robots are
  created only when `testMode === true` **and** `r.drafters.length === 1`.
  Never infer test mode from the drafter count alone — a real draft night where
  one person has joined so far must keep saying "Need at least 2 drafters".
- Robots are appended *after* the existing slot-compression step, so the human
  is slot 1 and the robots are 2, 3 and 4. Name them so nobody could mistake
  one for a person — `Robo 2`, `Robo 3`, `Robo 4` — and give each a
  `randomUUID()` token that is never returned to anyone, so every existing
  token check keeps working untouched.
- Set `r.test = true` in the same mutation. That flag is what item 8 filters
  on, and it should ride into the archive with the rest of the room.
- Show it loudly: a **TEST DRAFT** banner in the topbar, and a robot marker
  next to bot names in `Lobby`, `TeamsPanel` and the pick feed. A test draft
  mistaken for the real one is worse than having no test mode.

Watch out for:

- **One clock governs everyone, robots and human alike.** Dropping to 5s to
  make the robots quick also gives *you* 5 seconds to make each of your seven
  picks. Fine for a smoke test, useless for browsing the board. There is no way
  to change `pickSeconds` after Start — it is written in exactly one place,
  `/api/start` — so the choice is made once, in the lobby, and lived with.
  Around 15–20s is the setting that is quick without being unusable.
- **Robots only move when somebody polls.** `runAutopickIfExpired` fires from
  `/api/state`, and `page.tsx` skips the poll entirely while `document.hidden`.
  With one human in the room, backgrounding the tab freezes the robots dead.
  That is the existing design meeting its smallest case rather than a new bug,
  but say so on the banner — and item 9 makes the hidden tab keep polling,
  which fixes this as a side effect.
- **Do not push the clock under the poll interval.** `POLL_MS` is 2s, so a 5s
  pick actually resolves as 5–7s. That is exactly why `MIN_PICK_SECONDS` is 5
  and why `roster.ts` says so in a comment; the floor is not arbitrary and
  should not be lowered for robots.
- **Reset must take the robots with it.** `/api/reset` without `clearDrafters`
  keeps `r.drafters` — which would leave a lobby holding one human and three
  robots and no way to remove them. Have reset always drop `d.bot` drafters and
  clear `r.test`, whatever `clearDrafters` says.
- **Deterministic by design.** `bestAvailableFor` walks the ESPN-ranked pool,
  so every robot takes the best legal player and two test drafts against the
  same pool come out identical. Right for testing, wrong for realism — if a
  less predictable robot is ever wanted, randomize among the top few **inside
  test mode only**. Real autopick being predictable is a feature.
- **`totalPicks` becomes 28.** A solo test is a full 28-pick draft of which the
  human makes seven — a couple of minutes at 5s, half an hour at 90s.
- **Joining is already closed.** `/api/join` refuses once `status !== 'lobby'`,
  so nobody can wander into a running test. Good as-is.

## 8. A page for saved drafts — review and download

**Depends on item 6.** Item 6 archives drafts; this is the front door to them.
Build 6 first or the page has nothing to list.

**The shape.** A `/drafts` route listing every archived draft — label, date,
drafter count, pick count, a TEST tag from item 7's `room.test` — with the
three existing export links per row, and a Delete on test drafts only.

**Sketch.**

- `DraftStore` grows `listArchives()`, `readArchive(id)` and `deleteArchive(id)`
  alongside item 6's `archive()`.
- **The index must hold summaries, not drafts.** Keep `jpll:drafts` as a list
  of `{ id, label, at, drafters, picks, test }` records — a few dozen bytes
  each — and the full ~24 KB document under `jpll:draft:<id>`, read only when
  someone opens or exports one. Rendering the list by loading every archive
  would undo item 6's entire bandwidth argument.
- **Reading stays open.** `/api/export`, `/api/players` and `/api/state` are
  all unauthenticated already (item 4 leans on exactly that), so `GET
  /api/drafts` should be too. Once tokens are stripped there is nothing private
  in an archive.
- Reuse the export route rather than writing a second one:
  `/api/export?draft=<id>&format=rosters|picks|json`, resolving players from
  the archive's **snapshot** instead of `getPlayers()`. That is item 6's trap,
  and it is the whole reason the page is worth anything a year later.

**Delete: only test drafts, and no authentication anywhere.**

The obvious design — gate delete on the commissioner — does not work and is not
needed. It does not work because the archive list is not the live room: after a
`clearDrafters` reset, `commissionerId` is `null` and *nobody* would qualify,
so real drafts would become undeletable by accident rather than by decision.
And it is not needed, because **"only me" already exists and costs nothing to
use**: the Upstash Data Browser, reached through the Vercel login this project
already has, is a capability nobody else in the league has. Item 1 documents
the path (Vercel → Storage → `upstash-kv-green-fountain` → Data Browser). There
is no reason to rebuild that as an identity system inside the app.

So delete is split by **what is being deleted**, not by who is asking:

- **Test drafts: anyone deletes them, one tap, no token, no confirmation
  dialog.** They are worthless by definition and they are what will actually
  clutter the list. Nothing is lost and nobody needs to be identified.
- **Real drafts: no delete control in the app at all.** Not for the
  commissioner, not for anyone. The button does not exist.
- **If a real draft ever genuinely must go:** delete the `jpll:draft:<id>` key
  and its index entry in the Upstash Data Browser. A once-in-years action, from
  a laptop, by the one person who can.

**Why dropping the real-draft button is not a cop-out.** Item 6's own numbers
settle it: one draft a year, ~24 KB each, roughly 10,800 in the free tier.
Deleting a real draft solves no problem the league actually has. The button's
only realistic use is destroying the 2026 results by accident — and it is the
one destructive control in the app that no Reset can walk back. Removing it
removes the authentication question along with it.

**The trade, stated plainly:** you cannot remove a real draft from your phone.
Given the alternative is an auth system guarding a button that should not be
pressed, that is the right way round.

Mechanics:

- **`DELETE /api/drafts/<id>`, never a GET.** A link prefetcher or a stray tap
  must not be able to delete anything.
- **The server decides what is a test draft, not the caller.** Load the
  archive's summary and refuse unless `test === true`. The client sends only an
  id; a request claiming "this one is a test" is never believed. `room.test` is
  safe to gate on precisely because item 7 sets it server-side in `/api/start`
  and no client can write it.
- **Fail closed on the unknown.** Any archive written before item 7 has no
  `test` field at all, so `test === true` is false and it is not deletable.
  That is the correct default: `archive/2026/` is exactly such a draft.
- **Order the two writes so a failure is safe.** Remove the index entry first,
  then the `jpll:draft:<id>` key. A torn delete then leaves an orphaned,
  unreferenced key — invisible and harmless — instead of a list row pointing at
  nothing.

**Rejected, for the record.** A device-bound owner key (a permanent blob in one
browser's `localStorage`) is the same copyable-cookie problem item 4 describes,
and a new phone or a cleared cache locks the owner out of their own archive.
First-to-claim ownership is `if (!room.commissionerId)` again, and item 1 is
what that cost. Do not re-propose either.

Watch out for:

- **The archive of record already exists on disk.** `archive/2026/` holds the
  2026 picks CSV, rosters CSV and JSON, committed to the repo. That copy is the
  one that outlives Upstash, and the two should not silently disagree — either
  seed the archive store from it, or say on the page that pre-feature drafts
  live in the repo.
- **Nothing here needs a poll.** It is a static list: fetch on mount, no
  interval. Do not let it inherit `page.tsx`'s polling reflex.
- **Deleting the test draft you are looking at.** Navigate back to the list
  on success rather than leaving a dead detail view behind.
- **Label collisions.** "2026 season" twice is confusing, not an error. Key on
  `id`, show the date beside the label, and let duplicates through rather than
  inventing a uniqueness rule nobody asked for.

## 9. A hidden tab never learns it is your turn

This is probably *why* autopicks happen. In `page.tsx` the poll is
`if (!document.hidden) refresh()`, so a backgrounded tab stops polling
entirely — no clock, no state, no notice. The drafter who switched apps to read
a text is precisely the drafter who gets auto-drafted. Two small parts:

- Keep a **slow** poll (10s, the existing `IDLE_POLL_MS`) alive while hidden,
  but only while `status === 'active'`. One hidden tab at 10s costs a fifth of
  a visible one, and the existing stop-at-complete still covers the tab left
  open for a month.
- On the transition into `isMyTurn`, fire a `Notification` and set
  `document.title` to a "YOUR PICK" alert, restoring it when the turn ends. Ask
  for notification permission once, **in the lobby**, never mid-draft. The
  title change still works where notifications are denied, and on iOS Safari,
  where web notifications need the site installed to the home screen — so the
  title is the fallback that has to carry the feature, not a nicety.

Watch out for:

- **A hidden tab that polls also autopicks.** `/api/state` runs
  `runAutopickIfExpired` for every caller, so this quietly adds background
  drivers of other people's lapsed clocks. That is the existing design (item 4
  makes the same observation about watchers) and it is arguably good — the
  draft stalls less — but it means "resume polling while hidden" is not a
  read-only change.
- **Bandwidth.** Ten tabs left hidden through a 90-minute draft at 10s is ~5,400
  extra polls. Against the ~21,000 a draft already spends that is real but not
  frightening; it is also the reason to keep the hidden cadence at 10s and
  resist making it 2s "so the notification is prompt".
- **Do not notify for someone else's turn.** Fire only on the false→true edge
  of `isMyTurn`, and never during the opening grace, or the first thing every
  drafter learns about the feature is that it lies.

Cheapest large improvement on this list: it attacks the cause of the thing
item 2 exists to clean up after.
