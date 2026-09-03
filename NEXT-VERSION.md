# Next version — deferred work

Nothing here was changed before the 2026-09-03 draft, deliberately. These are
notes for afterwards.

## 1. Better admin control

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

**Options, roughly in order of preference:**

- **Admin secret override.** An `ADMIN_SECRET` env var that authorises reset
  (and pause) regardless of `commissionerId`. The deployment owner always holds
  it, so nobody can be locked out. Smallest change, biggest guarantee.
- **Commissioner transfer.** Let the current commissioner hand the role to
  another drafter; optionally let anyone claim it while the room is empty.
- **Claim-by-name.** Configure the commissioner's name in an env var and assign
  the role when that name joins, instead of first-come.

## 2. Undo for the commissioner

Let the commissioner reverse the last pick — for a misclick, or an autopick that
fired while someone was reconnecting. Today the only remedy is Reset, which
destroys the entire draft.

**Sketch:** `POST /api/undo`, commissioner-only, pops the last entry from
`room.picks`, and:

- restores the clock (`deadline = now + pickSeconds * 1000`) for whoever is put
  back on the clock,
- clears `status: 'complete'` back to `'active'` if the draft had just finished,
- refuses when `picks` is empty.

Watch out for:

- **The atomic store.** Undo must go through `store.update()` like every other
  mutation, or it can race with an in-flight pick.
- **Autopick.** An undo immediately followed by a lapsed deadline could
  auto-redraft the same player. Consider pausing automatically on undo, or
  giving a fresh full clock (the latter is simpler and matches unpause).
- **Overall numbering.** `pick.overall` is derived from `picks.length`, so
  popping the last element keeps numbering consistent — but only if undo always
  removes the *last* pick, never an arbitrary one.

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
