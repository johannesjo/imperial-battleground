# Online play

> Status: **phase 1: friend matches by invite link.** Built on Supabase like 7 seconds:
> anonymous auth, Postgres row-level security, Realtime for live updates.

## Why this is cheap to build

The rules are already a deterministic, transport-independent authority:
`applyBattleCommand` (`src/commands.ts`) validates every order against a
`stateFingerprint` of the board, and combat has no dice. A whole battle can be
rebuilt from **the starting state plus the ordered commands**. Online play only
has to store those commands durably and share them.

Unlike 7 seconds, which resolves simultaneous rounds, Imperial Battleground has
**alternating turns**. Only deployment is simultaneous and hidden.

## Model

1. **Create.** The host picks a scenario. The deployment-phase `GameState`
   (unit ids included) becomes the match's `initial_state`, and the host gets a
   `?match=<id>` link. The host plays Blue and moves first.
2. **Join.** The guest opens the link, and `ib_join_match` gives them the free
   seat (Red). Open matches can't be read or listed through RLS, so only
   someone holding the link can join. The guest plays the match only if
   `initial_state` is exactly the scenario's fresh armies
   (`isFairInitialState`), so a host can't hand themselves veterans.
3. **Deploy (commit–reveal).** Each side arranges its home row privately and
   presses Ready. That commits `SHA-256(salt | formation)`. Once both
   commitments exist, each client reveals `formation + salt`, and the other side
   verifies it. The salt is needed because a formation has only a few thousand
   possibilities. SHA-256 is used rather than a 32-bit hash, so a committer
   can't grind a second formation with the same hash. The salt is kept in
   `localStorage` until the reveal.
4. **Battle (turn log).** Each turn is one row in `ib_turns`: every
   `BattleCommand` the player gave that turn, and the fingerprint after the
   handoff. The player moves locally with full undo and submits on End turn
   (or when a move wins the battle mid-turn). The opponent replays the row
   through the command authority, checks the fingerprint, and animates it the
   same way as the computer's turns.
5. **End.** A result is written only by the side it goes against. After
   replaying a turn that wins the battle, the loser's client sets the
   opponent's win. Resigning (Retreat) does the same, and works at any point
   in the battle, including on the opponent's turn. While waiting for an
   opponent to join or reveal, "Leave battle" returns to the menu, and the
   match can be resumed from "Your battles" (below) or its link. Idle matches become `abandoned` after `abandon_after`
   (14 days), and an abandoned battle has no winner.

**Your battles.** Tapping Multiplayer opens a list of the player's open and
active casual matches whenever there are any (the map menu keeps a "Your
battles" button too, and the Multiplayer card shows how many wait on the
player). The list is read straight from `ib_matches` and `ib_deployments`:
the select policies already limit rows to the player's own seats, so no
migration is needed. It never signs in, so a player who has never gone online
sees none. Whose move it is comes from `turn_count` and the deployment rows
(`src/online-battles.ts`). A battle won by the last logged turn stays `active`
until the loser's client confirms it; the device that saw it end hides it
(`ib-ended-battles` in `localStorage`) until the server lists it as over. The list belongs to this device's anonymous session; another
device or browser is another player.

**Opponent names and pictures** (`0012_player_identity.sql`). Each side writes
its own name, and a picture when it has one, onto its seat of the match
(`host_name`/`host_avatar`, `guest_name`/`guest_avatar`); a trigger refuses
writes to the other seat, and only the two players can read the row. The name
is the one typed under "Your name" (Multiplayer map menu or Your battles), or
else the player's Play Games name once they have signed in to Ranked on this
device; the picture is the Play Games avatar. Pictures must be Google-hosted
(`ib_valid_avatar`), so a match can't make the opponent's device load an
arbitrary address. A client writes its identity each time it opens a battle,
and to every listed battle when the name changes. The opponent's name replaces
"RED ARMY"/"BLUE ARMY" on their status bar (with the picture), and shows in the
line above the orders and in Your battles. Ranked profiles keep the Play Games
avatar too (`avatar_url`, on every public card). Without the migration,
clients carry on without names.

: online
handoffs are confirmed automatically. The log is append-only, and a match can
always be rebuilt with `reconstructBattle(initial, blue, red, turns)`.

## Rules versions

A match can only be rebuilt under the rules it was played with. Any change to combat, movement,
terrain, retreats, scenarios or the state shape changes outcomes and fingerprints, so a match begun
under older rules fails verification under newer ones ("Turn outcome does not match its
fingerprint"). Rule changes are rare, so a bump is handled as a deploy event rather than kept
compatible:

- `RULES_VERSION` (`src/types.ts`) names the current rules. `src/__tests__/rules-version.test.ts`
  is a tripwire: a fixed grid of about 2,000 scripted attacks (every troop type, terrain, stack,
  flank and square, with fallbacks, cornered regiments and advances), plus the next turn's moves,
  must end as recorded. No AI is involved. When it fails, bump `RULES_VERSION` and update `GOLDEN`.
- Every match is stamped: `createDeploymentState` sets `GameState.rules`, so the version lands in
  `initial_state`, which the database keeps immutable. No stamp means version 1. Fingerprints
  ignore it.
- Opening a match stamped with another version shows "This battle was made with an older version
  of the game and can't be continued" (or asks a newer one's players to reload/update), instead of
  a verification failure. A casual joiner is seated first, then refused; casual stragglers are left
  to the idle sweep.
- Ranked: see `docs/ranked-backend.md`. The referee refuses clients on another version and voids
  matches stamped with another version (no rating change).
- Each bump ships a migration ending every battle in play (see DEPLOYMENT.md).
- Replays are `BattleReplay { version: 2, rules, ... }`; `replayBattle` refuses version 1 files and
  other rules versions with "This replay was made with an older (newer) version of the game".

## Trust model

Clients verify each other: every turn is replayed through the rules, and a
forged or desynced turn is rejected with a visible error. The database enforces
everything that doesn't need the rules engine:

- seats are bound to `auth.uid()`, and the guest seat is taken only by the
  joining player
- status changes are whitelisted. A player may only award the win to their
  opponent, never claim it, because a claimed win would look like a
  concession on the other screen. The host may cancel a match nobody has
  joined. Only server jobs mark a match `abandoned`. If the loser never
  returns, a won match ends up `abandoned`. Both clients still show the
  result from the turn log
- turns alternate and append strictly in order (`turn_index = turn_count`)
- turns are only accepted once both formations are revealed, and only while
  the match is active
- commitments are write-once, and a reveal is allowed once, after both commits
- identity, scenario and `initial_state` are immutable
- finished results are final
- `turn_count`, `fingerprint` and `last_move_at` are written only by the
  activity triggers. Insert triggers set status, clocks and timestamps, so
  clients can't forge them
- a reveal must include both formation and salt. The hash itself is checked by
  the opponent's client

A cheater can still write an illegal turn. Their opponent's client refuses it,
but the match then stalls. A server referee is phase 3 below.

## Schema

`supabase/migrations/0001_online_matches.sql`. All tables are prefixed `ib_`,
so the game can share the 7 seconds Supabase project.

| table            | key                       | purpose                                              |
| ---------------- | ------------------------- | ---------------------------------------------------- |
| `ib_matches`     | `id`                      | seats, scenario, `initial_state`, status, turn count |
| `ib_deployments` | `(match_id, seat)`        | formation commitment, then reveal                    |
| `ib_turns`       | `(match_id, turn_index)`  | append-only turn log                                 |
| `ib_push_devices`| `(player, token)`         | turn alert devices (0013, see `docs/turn-alerts.md`) |

## Code map

| file                     | responsibility                                                       |
| ------------------------ | -------------------------------------------------------------------- |
| `src/online-core.ts`     | **pure**: formations, commit hashing, battle start, turn replay and verification (tested in `src/__tests__/online-core.test.ts`) |
| `src/online.ts`          | Supabase client, anonymous auth, match links, retry helper           |
| `src/online-match.ts`    | create/join, the "Your battles" query, commit/reveal, submit turns, live snapshot feed (Realtime with a 15 s poll fallback) |
| `src/online-battles.ts`  | **pure**: the "Your battles" list: whose move each match waits on, and its order |
| `src/ui/my-battles.ts`   | the "Your battles" dialog, the Multiplayer card badge and the map menu button |
| `src/ui/online-play.ts`  | "Online · invite a friend" mode, invite dialog, replaying opponent turns; input locking is in `src/battle-controller.ts` |
| `src/turn-alerts.ts`, `src/ui/turn-alerts.ts` | turn alerts: device registration, the one-time offer and options toggle (see `docs/turn-alerts.md`) |
| `src/daily.ts`           | Daily March leaderboard: submit a run, read the board (helpers tested in `src/__tests__/daily.test.ts`) |

## Daily March leaderboard

The Horde's Daily March seeds the run with the UTC date (`dailyKey()`), so
everyone gets the same offers that day. `supabase/migrations/0006_horde_daily.sql`
adds its board, using the same anonymous session as casual play:

- `ib_horde_daily` — one row per `(day, player)`: commander, waves cleared
  (0–10), regiments lost (0–500), `created_at`. Row-level security denies
  every client row and the API roles have no table grants; it is reached only
  through the two functions below (security definer, `search_path` pinned).
- `ib_horde_daily_submit(day, commander, waves, lost)` — signed-in callers only
  (anonymous users have the `authenticated` role). The day must be today in UTC,
  give or take one. The first run counts; later calls return `false` and change
  nothing. The client also remembers the day in `localStorage`
  (`ib-daily-submitted`) and labels later runs practice.
- `ib_horde_daily_board(day, limit = 20)` — readable signed out too. It returns the
  top `limit` runs (clamped to 1–100) by waves, then fewest retries, then fewest
  losses, then earliest, plus the caller's own row with its place. Rows carry a
  generated name and a `mine` flag, never the player id.

`supabase/migrations/0014_horde_daily_retries.sql` adds `retries` (0–1000): the
waves the board run fought again, either a retry after defeat or a battle resumed
after the armies had met (the checkpoint's `begun` flag). The client sends it as a
fifth submit argument; the four-argument submit stays for older app versions and
leaves retries null, ranked after counted runs with the same waves. A client facing
a backend without 0014 falls back to it.

Names come from `ib_private.ib_horde_name(uuid)`: the MD5 of the player id picks a
rank, an adjective and an animal ("Captain Iron Hawk"). They are stable and free
of user text, but not unique (1,152 combinations). The function is not exposed
through the API.

**Scores are client-reported.** Nothing replays a daily run; the server only
checks that an entry is well-formed and keeps one per player per day. Someone can
send any result within the bounds, or make more anonymous accounts for more entries.
That is accepted for a friendly board. A refereed board would need the run's
choices sent and replayed, like ranked turns.

The client never throws or hangs on the board: sign-in and each request time
out, and offline the board shows "out of reach".

The day's board run is the first one started that day. When it starts, the
client stores a record in `localStorage` (`ib-daily-record`) and updates it
after each cleared wave. A separate wave checkpoint (`ib-daily-save`) preserves
the army, seed, pending reward/route and board eligibility. Reloading resumes
the same attempt from the start of its current wave; defeat also keeps this
checkpoint for retry. Neither event submits or creates another attempt. The record is sent when the run ends. Failed submissions
are retried when Daily March next opens, while the server still accepts that day.
Old saved runs remain playable after that submission window closes. Ordinary
Horde uses its own checkpoint (`ib-horde-save`); neither mode overwrites the other. Daily battles always use
the Veteran AI, whatever the solo setting, with no glory modifiers and no Command Cards.

Limits of this client-side bookkeeping: clearing site data, using another
device, or setting the clock ahead (to practise tomorrow's seed, which the
server accepts as today ± 1) all get around it. Because combat and the AI are
deterministic, a replayed daily battle unfolds the same way each time. Like the
scores themselves, this is fine for a friendly board.

## Deployment checklist

The game uses the 7 seconds project by default. Set `VITE_SUPABASE_URL` /
`VITE_SUPABASE_ANON_KEY` at build time to use another project.

1. Apply `supabase/migrations/0001_online_matches.sql` in the dashboard SQL
   editor (or with `supabase db push`). It is additive and doesn't touch the
   7 seconds tables.
2. Anonymous sign-ins must be enabled (they already are for 7 seconds).
3. *(Optional)* Enable `pg_cron` so idle matches are abandoned hourly.
4. Rebuild and redeploy the client (GitHub Pages / Android).

## Live verification — October 7, 2026

The shared project `puoxmqovckvfoqyihasl` has the multiplayer tables, RLS,
Realtime publication, invite RPC and current result guard installed. Checks passed:

- 229 tests, TypeScript check and production build.
- Two independent anonymous players: invite privacy, joining/rejoining, both
  formation commitments/reveals, alternating turns and matching reconstructed state.
- Realtime events on all three tables; rejection of wrong-seat turns, self-awarded
  wins, forged progress/activity, changed scenario and repeated reveals.
- Two browser origins using the current build: create/join, sealed-formation reload,
  reveal, turn handoff and opponent-turn resignation with the guest receiving the result.

The previous server on port 3001 and the public GitHub Pages site were serving older
builds. GitHub Pages had no Online menu and its privacy-policy URL returned 404.
The corrected privacy text is local; publish it with the multiplayer client.
Review the Play Data safety draft for the newly stored online match/authentication data.
No web deployment or Git push was performed during these checks.

With explicit approval, `pg_cron` was enabled and the active job
`ib-expire-abandoned-matches` was scheduled for minute 17 of every hour
(`17 * * * *`). It calls `public.ib_expire_abandoned_matches()` to mark open or
active matches abandoned after 14 idle days. A manual verification call succeeded
and returned 0 expired matches. Expiration does not delete match data or anonymous users.

## Next phases

- **Phase 2:**
  - ~~"your turn" push~~: done for the Android app as turn alerts (FCM), see `docs/turn-alerts.md`.
    Browser Web Push is still open.
  - lazy-loading the Supabase bundle so solo play starts faster
- **Phase 3:** quick match against random opponents; a server referee (an
  Edge Function that replays each turn with the same rules bundle and rejects
  illegal ones, like 7 seconds' `resolve-round`).
