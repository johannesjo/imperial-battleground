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
   link still resumes the match. Idle matches become `abandoned` after `abandon_after`
   (14 days), and an abandoned battle has no winner.

`continue` (the pass-and-play handoff screen) is never logged: online
handoffs are confirmed automatically. The log is append-only, and a match can
always be rebuilt with `reconstructBattle(initial, blue, red, turns)`.

## Rules versions

A match can only be rebuilt under the rules it was played with. Any change to combat, movement,
terrain, retreats, scenarios or the state shape changes outcomes and fingerprints, so a match begun
under older rules fails verification under newer ones ("Turn outcome does not match its
fingerprint"). `RULES_VERSION` in `src/types.ts` names the current rules:

- **Bump it in the same change as any such rule change.** `src/__tests__/rules-version.test.ts`
  plays three scripted computer-vs-computer battles (fallbacks, cornered regiments, advances, woods,
  hills and farmhouses) through the command authority and compares them with a recorded
  fingerprint. When it fails, update `GOLDEN`, and bump `RULES_VERSION` too unless only the AI
  changed (the AI plays those battles). Art, text, sound and AI changes need no bump. Rebuild the
  referee (`bun run ranked:bundle`) as for every rule change.
- **Matches record it.** `ib_matches.rules_version` (migration 0006) is written by the casual host's
  client and, for ranked matches, by the referee. It is immutable.
- **Casual.** `ib_join_match(m_id, rules)` refuses a joiner on other rules before seating them (the
  error names the match's version). A participant on other rules gets the match back, and the client
  shows "This battle was made with an older version of the game and can't be continued" (or, for a
  newer match, asks to reload/update) instead of a verification failure. Such matches are left to the
  idle sweep.
- **Ranked.** See `docs/ranked-backend.md`: clients send their version with every request, outdated
  apps are told to update, and a match on older rules is voided (abandoned, no rating change).
- **Replays** are `BattleReplay { version: 2, rules, ... }`. `replayBattle` refuses version 1 files
  and other rules versions with "This replay was made with an older (newer) version of the game".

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

`supabase/migrations/0001_online_matches.sql` (0006 adds `rules_version`). All tables are prefixed `ib_`,
so the game can share the 7 seconds Supabase project.

| table            | key                       | purpose                                              |
| ---------------- | ------------------------- | ---------------------------------------------------- |
| `ib_matches`     | `id`                      | seats, scenario, `initial_state`, rules version, status, turn count |
| `ib_deployments` | `(match_id, seat)`        | formation commitment, then reveal                    |
| `ib_turns`       | `(match_id, turn_index)`  | append-only turn log                                 |

## Code map

| file                     | responsibility                                                       |
| ------------------------ | -------------------------------------------------------------------- |
| `src/online-core.ts`     | **pure**: formations, commit hashing, battle start, turn replay and verification (tested in `src/__tests__/online-core.test.ts`) |
| `src/online.ts`          | Supabase client, anonymous auth, match links, retry helper           |
| `src/online-match.ts`    | create/join, commit/reveal, submit turns, live snapshot feed (Realtime with a 15 s poll fallback) |
| `src/main.ts`            | "Online · invite a friend" mode, invite dialog, input locking, replaying opponent turns |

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
  - a "My battles" list so a player can resume several matches
  - "your turn" Web Push, reusing 7 seconds' `notify-turn` function
  - lazy-loading the Supabase bundle so solo play starts faster
- **Phase 3:** quick match against random opponents; a server referee (an
  Edge Function that replays each turn with the same rules bundle and rejects
  illegal ones, like 7 seconds' `resolve-round`).
