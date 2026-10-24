# Android ranked battles

Ranked games use a verified Play Games display name and our own Elo leaderboard. There is no Google leaderboard. Battles start only from random matchmaking: choosing your opponent would make it trivial to feed one account wins, so friends play each other in casual Multiplayer. Casual online play remains anonymous and follows its existing protocol.

## Setup

Production uses the dedicated project `vkludfsfmqsrvbdakkbf`. The dated setup
notes below describe the former shared project, not the current deployment target.

1. Migrations and the `ib-ranked` deployment are automated on pushes to `main` (see DEPLOYMENT.md, "Supabase backend"); the steps below describe what that does and the one-time manual setup. Apply `supabase/migrations/0001_online_matches.sql`, then `0002_ranked_matches.sql`, then `0003_ranked_ladder.sql` through `0011_seal_before_join.sql` in order to the intended Supabase project. Apply 0008 before deploying the `ib-ranked` function that offers `matchmake`. Apply 0003 before deploying the matching `ib-ranked` function: its `me`, `leaderboard` and `match` actions call the read models 0003 adds. Apply it once, in a single transaction (Supabase migrations and `psql -1` do this), so no result can land between the `guest_delta` backfill and its NOT NULL constraint. 0003 backfills `guest_delta` as the negated host change, `scenario` from surviving match rows, and `peak_rating` by replaying each player's own results. These tables use the `ib_` prefix; do not replace Supabase authentication tables. Each migration is applied exactly once; the runner's history enforces this. Do not rerun migration 0001 after 0002: its original casual trigger setup would replace the ranked/casual trigger split.
2. Enable Google's Supabase authentication provider and native ID token sign-in. Configure the Google Web OAuth client used by the Android plugin and allow the appropriate native Android client audience, following Supabase's Google provider settings. Keep anonymous sign-ins enabled for casual play.
3. Configure Play Games Services for the Android app/signing certificates, enable the Google Play Games Services API, and link a game-server credential using that same Web OAuth client. Publish the Play Games configuration or add authorized test accounts before testing.
4. Configure Edge Function secrets: `GOOGLE_WEB_CLIENT_ID`, `GOOGLE_WEB_CLIENT_SECRET`, and `PGS_APP_ID`. Supabase provides `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`; the service key and OAuth client secret never belong in the client bundle. The Web client ID and numeric PGS application ID are public configuration.
5. Run `bun scripts/build-ranked-referee.ts` after changing game rules or the referee. Commit the generated `supabase/functions/ib-ranked/referee.js` alongside source changes. It bundles the current deterministic rules for the Deno deployment boundary.
6. Deploy with `supabase functions deploy ib-ranked`. `supabase/config.toml` disables the legacy-secret-only gateway check so ES256 sessions can reach the handler. The function verifies every bearer token through `auth.getUser()` and rejects anonymous/non-Google accounts before any game operation. Deploy rules and the matching client version together; matches and clients on other rules versions are refused (see "Rules versions" below).
7. Enable `pg_cron` if hourly expiration is wanted. The original migration schedules `ib_expire_abandoned_matches`; if cron was enabled afterward, rerun only its cron-scheduling block, not the entire original migration. Without cron, an authenticated mutation also resolves an expired match.

Native Google sign-in exchanges an ID token plus nonce for a permanent Supabase session. The client uses separate persisted sessions for ranked Google authentication and casual anonymous authentication. Play Games provides a short-lived server authorization code; the client sends it once to the profile endpoint. The function exchanges it for a temporary access token, calls the configured application's `verify` endpoint and `players/me`, and binds the verified Play Games player ID uniquely to the authenticated Supabase user. The Play Games account can differ from the Google login account; once bound, neither account can be rebound to another profile. Google tokens, email addresses, and avatars are not stored in ranked profile tables. The dedicated Imperial Supabase authentication service maintains its Google login identity.

Google documents the [server authorization exchange](https://developer.android.com/games/pgs/android/server-access) and [application verification](https://developers.google.com/games/services/web/api/applications/verify).

## Endpoint

POST `/functions/v1/ib-ranked` with the Supabase access token in `Authorization: Bearer …` and JSON `{action,rules,...parameters}`, where `rules` is the client's `RULES_VERSION`. Errors use a non-2xx response with `{error:string}`; invalid actions use 400/409, a client on another rules version 426, and transient backend failures use 503 so turn submissions can retry. Every action requires a permanent Google session. A verified profile is required for game mutations. The client uses participant RLS and Realtime subscriptions to read `ib_matches`, `ib_deployments`, and `ib_turns` afterward. Do not use casual write operations for ranked games.

| Action | Parameters | Response |
|---|---|---|
| `profile` | `serverAuthCode` | `{profile}` |
| `me` | none | `{profile:null\|card,matches:[battle],history:[result]}` |
| `leaderboard` | none | `{players:[card],you:null\|card}` |
| `match` | `id` | `{battle:{seat,status,opponent,stakes,result}}` |
| `create` | `scenario` (integer 0–2) | `{match:raw match row}` |
| `matchmake` | none | `{match:raw match row}` |
| `cancel` | `id` | `{match}` |
| `join` | `id` | `{match}` |
| `commit` | `id,seat,commitHash` | `{match}` |
| `reveal` | `id,seat?,formation,salt` | `{match}` |
| `turn` | `id,index,turn:{seat,commands,fingerprint}` | `{match}` |
| `resign` | `id` | `{match}` |
| `deleteProfile` | none | `{deleted:true}` |

Public `profile` fields are `display_name,rating,games,wins,losses`. A ladder `card` adds `peak_rating`, `provisional` (fewer than 10 rated games), `rank` and `you` (the card is the caller's). `rank` is standard competition ranking among players with at least one rated result (ties share a rank; unrated players have `null`). No Google/Play Games/Supabase identifiers appear in cards, battles, history or the leaderboard. The leaderboard lists the top 100 rated players; `you` is the caller's own card so players outside it still see their rank.

`me.matches` lists the caller's open and active ranked battles (at most ten exist), the caller's moves first. Each `battle` has `id,scenario,status,seat,turn_count,updated_at`, the opponent's card (or `null` before someone joins), `deploying`, `sealed` (the caller's formation is committed, so a remaining deployment move is the reveal), and `state`: `invite`, `your_turn` (deploy, reveal or play), `their_turn`, `expired` (past the idle limit but not yet resolved by the hourly job or the next mutation; nobody's move), or for finished battles `won`/`lost`/`abandoned` with the caller's rating `delta`. `me.history` lists the caller's latest 20 rated results: `match_id,scenario,opponent` (display name, `null` once that profile is deleted), `won,delta,reason,finished_at`. History comes from the result records, so it survives deletion of the match itself.

`match` is the battle header for a participant: `seat,status,expired`, the opponent card, `stakes:{win,loss}` (the caller's rating change for each outcome, computed with the same formula that rates the result) while the battle is open or active and within the idle limit, and once rated `result:{won,reason,delta,rating,rank}`. Non-participants receive 400 `Not your match`. The match row includes `ranked:true`. Participant match rows contain Supabase participant UUIDs as required by the existing online protocol. Profile names come exclusively from Google's verified Play Games response. The client should render them as text.

The Edge Function refuses `create` and refuses `join` from anyone who does not already hold a seat (403), whatever the client's rules version, so older apps that still offer invites cannot use them; `join` only reopens the caller's own battle. Invites created before that stay in the database (and `ib_ranked_mutate` still supports `create`/`join` for service-role callers); nobody can join them, and their host can `cancel` them or let them expire. The rest of this paragraph describes the legacy invite path. Creating a room reuses the caller's unjoined room for that scenario, making lost-response retries safe. Result records outlive deleted matches, so a trigger rejects a new ranked match whose id already has a result (as a unique violation, which makes the function draw another id); otherwise the new match would inherit that result and could never be rated. A player can create a new room only while they have fewer than ten open/active rooms. The host is Blue and moves first. Invite IDs are six uniformly sampled characters, and joining requires possession of the invite. Existing participants can rejoin safely. There is no open-room listing. Invite URLs must include the client's ranked marker so the correct session/protocol is selected before joining.

`matchmake` (`ib_ranked_matchmake`, migration 0008) pairs the caller with a random player who is waiting on the same rules version, taking the guest seat (Red) of their battle. If nobody is waiting, it opens a waiting battle on a randomly drawn map with `matchmaking=true`, hosted by the caller (Blue), which the next searcher joins; the battle list marks it with `matchmaking:true` while its state is `invite`. A global advisory lock serializes searches, so two simultaneous searchers pair up instead of both waiting. Retries are idempotent: a caller still waiting gets their waiting battle back, and one whose battle became active within the last two minutes, in either seat (someone may have joined the battle they opened before their retry arrived), and who has not committed a formation gets that battle back. Nobody is paired with themselves, `create` never reuses a matchmaking battle as an invite (so invites stay private), the ten-battle limit applies, and `matchmaking` is immutable. Pairing is uniformly random among waiting players, not rating-based. The host can withdraw a waiting battle (or an unjoined invite) with `cancel`, which abandons it only while nobody has joined, so it can never become a rated resignation; it returns the current row either way. Otherwise a waiting battle expires like any open invite after 14 days.

### AI commanders

Migration 0009 adds AI commanders so a search never waits long when nobody else is online. They are ordinary rows in `ib_ranked_profiles` (fixed UUIDs that are not Supabase users, `pgs_player_id` `ai:…`, display names ending in "(AI)"), listed in `ib_ranked_bots` with a `difficulty` (`recruit` or `veteran`, the solo AI levels) and an `enabled` flag. Two are seeded: Drillmaster (AI), recruit, starting at 1100, and Old Guard (AI), veteran, starting at 1300.

- **Seating.** `ib_ranked_assign_bots(wait default 1 minute)` seats an enabled commander as Red in every matchmaking battle that has waited at least `wait` without a human joining, choosing the one rated closest to the host (ties at random). It takes the matchmaking lock, so a human searching at the same moment pairs first or not at all. A player has at most three unfinished battles against commanders; beyond that their battle keeps waiting for a human. pg_cron runs it every minute (`ib-ranked-assign-bots`), and the Edge Function also runs it on every `me` request; since 0010 it returns without taking the lock when no battle has waited long enough.
- **Moves.** After a player's `commit`, `reveal` or `turn`, and on `match` and `me` reads as a catch-up, the Edge Function makes whatever move a commander owes (`playBot`), after sending the response (`EdgeRuntime.waitUntil`). A commander commits only once its opponent has committed, so its formation can never inform theirs, and reveals only once they have revealed, so nobody can see it first and then let a battle they'd lose lapse unrevealed and unrated. Its formation is the quick deployment, mirrored or not, with a salt; both come from an HMAC of the match id keyed with the service-role key, so a retry recomputes the same commitment and players can't predict it. Turns come from the solo AI (`rankedBotTurn`), with a little score noise drawn from the secret part of that HMAC and the turn, so a line that beat a commander once doesn't simply win again. They go through `ib_ranked_mutate` exactly like a player's, after the referee has checked them. Concurrent runs are harmless: a retry plays the same turn and the mutations are idempotent. A battle screen waiting on a commander asks for the battle again (`match`) after 30 quiet seconds, which retries a failed run.
- **Ratings.** Battles against commanders are rated normally for the human player. Since 0010 commanders keep their fixed rating (their side of each result records 0), so nobody can pump or sink a commander with throwaway accounts; their games, wins and losses still count. Cards carry `bot: true`; commanders have no `rank`, are left out of the leaderboard, and don't count towards human ranks.
- **Retiring them.** `update public.ib_ranked_bots set enabled = false;` stops new seats; battles they already joined are still played to the end. Deleting them outright would also need their matches and results handled, so disabling is the intended switch.

Both players must commit before either reveals. Reveals must match the salted SHA-256 commitment and legal deployment rules. The service creates the initial state, replays the entire durable log, validates the proposed complete turn against the shared rules, and computes the winner. A service-only SQL RPC locks the match, compares its status/turn index, and appends the turn transactionally. Repeated identical commits/reveals/turns are safe; conflicting retries are rejected. Ranked writes through the casual RPC, ordinary table writes, and changing the ranked flag are blocked by database guards. Clients cannot publish a ranked result or choose a rating delta.

Elo begins at 1200 and uses the standard expected-score formula. Each side's change is computed with its own K-factor and rounded to the nearest integer: K=40 while that player has fewer than 10 rated games (provisional), then K=32. Two established or two provisional players therefore exchange equal points; a provisional player facing an established one moves further than their opponent. `ib_ranked_results.rating_delta` is the host's change and `guest_delta` the guest's (0003 backfills older rows as the negated host change). Profiles track `peak_rating`. The client derives display titles from rating: Recruit below 1050, Corporal, Sergeant (1150, where everyone starts), Lieutenant (1250), Captain (1350), Major (1450), Colonel (1550), General (1700) and Marshal (1850+). Finishing locks both profiles in UUID order and inserts a unique per-match result before changing ratings, so retries cannot rate a game twice. Any active resignation awards the opponent a rated win, including during deployment. An unjoined invite can be abandoned without a result. After 14 days without activity, an active battle whose two formations were revealed awards a rated win against the player whose turn is due; stalled deployment/open invites expire without ratings.

`deleteProfile` resolves active ranked matches as resignations, deletes the user's ranked profile (including the private Play Games binding, and with it the account's turn alert devices, see `docs/turn-alerts.md`) and all ranked matches/deployments/turn logs involving them, and clears their UUID from retained private result records. Opponents retain their earned rating/statistics and their own identifier in those private results. This endpoint deletes only the ranked profile and related ranked data. It does not delete casual match data or the Imperial Supabase authentication account; full account-deletion requests also cover those records. Recreating a deleted game profile starts fresh; no hidden identity tombstone is retained.

## Rules versions

Ranked matches carry the referee's `RULES_VERSION` in `initial_state.rules` (absent: 1); see `docs/online-play.md`.

- `create`, `join`, `commit`, `reveal` and `turn` from a client whose `rules` differ get 426 "…Reload or update the app…". The client stops retrying and shows it. Reads, profile actions and `resign` work on any version.
- A match stamped with another version can never be finished by this referee. The first request from a participant sets it `abandoned` with a direct service-role update: no result row, no rating change. The referee answers 409 "This battle was started on an older (or newer) version of the game and can't be continued…"; `resign` on such a match also abandons it and succeeds. A reused unjoined room from older rules is abandoned and a fresh one created.
- Each bump's migration abandons every battle in play, so the only outdated matches left are ones created in the minutes between that migration and the new referee going live. If neither player opens such a match again, the idle sweep can still award a rated timeout after 14 days; this was judged acceptable.

## Verification

- `bun test src/__tests__/ranked-edge.test.ts` exercises the actual Edge handler with mocked transport, covering transient errors, permanent validation failures, expired turn acknowledgments and JSONB retries.
- `bun test src/__tests__/ranked-view.test.ts` covers the in-battle header's fetch and retry rules (`src/ranked-view.ts`): one request per status/guest/turn change, backoff and giving up after three failures, waiting for a pending retry, refetching a change made mid-request, and stopping once the player leaves.
- `bun test src/__tests__/ranked-referee.test.ts` checks server initial states, commitment validation, illegal formations and authoritative turn replay.
- `IB_RANKED_SQL_TEST=1 bun test src/__tests__/ranked-sql.test.ts` seeds pre-0003 results, then runs 0003–0006 and 0008 (the 0007 rules bump runs in its own test) against a disposable PostgreSQL 16 Docker container with Supabase-style default function privileges (no network, ports or host mounts). It checks client write rejection, casual compatibility, private profile access, ordered/idempotent turns, exactly-once Elo with provisional and mixed K, expiration, profile deletion, the 0003 backfill, reuse of rated match ids, voiding a match and the rules-bump migration, that no read model is executable by API roles, and the ladder read models (battle states through deployment, reveal, play and expiry, stakes, results, history without UUIDs, ranks). Requires local Docker access and the `postgres:16-alpine` image. Without Docker, `IB_RANKED_PG_URL=postgresql://postgres@localhost:5432/postgres` runs the same tests in a scratch database on an existing local PostgreSQL 16 server and drops it afterwards.
- `bun run typecheck` and the full existing unit suite verify client compatibility.

Google/Play Games credential exchanges and deployed Supabase/Realtime behavior require configured credentials and a physical Android device or suitable Play-enabled emulator. No remote migration or function deployment is performed by these tests. Play Games profile verification establishes the account and application association; device attestation and protection against collusion/alternate accounts are outside this implementation.

## Live setup status — 7 October 2026

Historical snapshot; the October 8 and 10 updates below supersede the pending items.

**Migration 0003 applied (later on 7 October 2026)** through the Supabase connector, as one migration named `ranked_ladder`. It created `ib_private.schema_migrations` with 0001/0002 recorded as pre-existing and 0003 with the file's SHA-256, so the GitHub deployment won't re-apply them. Verification afterwards:
- All nine `ib_ranked_*` function bodies hash identically to a local PostgreSQL that applied the repository files.
- Columns, indexes, the `ib_ranked_fresh_id` trigger and `ib_private` are present.
- `anon`/`authenticated` can execute none of the ranked functions or use `ib_private`; `service_role` can execute the read models.
- The read models return empty results, and the Elo helper gives 20/−20/26.
- There were no ranked profiles, results or matches to backfill, and the 18 casual matches were unaffected.
- The security advisor reports nothing new from 0003.

**Migration 0004 applied** (`harden_functions`, also recorded in the runner history) to clear the security advisor's findings on `ib_` objects:
- `ib_my_seat` moved to `ib_private`, so it is no longer callable through the Data API. The RLS policies keep using it.
- The three security-definer trigger functions are no longer executable by API roles.
- Five guard/default functions have a fixed `search_path`.
- The ranked tables have explicit deny-all client policies.

A rolled-back live transaction then played a casual match as two signed-in clients: create, join, both commitments and reveals, and a turn. A third client saw none of it. No test rows remained, and all 18 casual matches were intact.

**Migration 0005 (`0005_drop_stale_seat_helper.sql`) is not applied yet.** It drops `public.ib_seat(text,uuid)`, a security-definer function from an earlier draft that the final 0001 removes but which still exists live. Nothing references it, and API roles cannot execute it. Applying it through the connector needs confirmation, because it drops a function; otherwise the GitHub workflow applies it on its first run. Like all migrations here, 0004 assumes Supabase's `anon`/`authenticated` roles exist.

Remaining advisor warnings are by design or not ours:
- **By design:** `ib_join_match` is the client's join RPC, and the `ib_` tables allow anonymous-auth players (casual play signs in anonymously).
- **7 Seconds objects:** `matches`, `players`, `turns`, `touch_updated_at`, `matches_guard`, `expire_abandoned_matches`, `is_match_participant`, `team_for_player`, `touch_match_activity`.
- **`cron` tables:** these belong to Supabase.
- **Project-wide auth setting:** leaked-password protection is off. Neither game uses password sign-in.

**`ib-ranked` version 3 deployed** through the connector, with `verify_jwt` still on. It is the repository's `index.ts` bundled with `referee.js` into one file, as before (`bun build supabase/functions/ib-ranked/index.ts --target=browser --external 'npm:*'`).

The deployed file was downloaded and diffed against that local bundle:
- The referee and every handler are byte-identical.
- The only differences are four local identifiers renamed by the bundler that built the original (`error2`, `d2`, `match2`). They behave the same.

This sandbox could not call the endpoint over the network, so an authenticated end-to-end request is still untested.

The reviewed ranked migration is applied to Supabase project `puoxmqovckvfoqyihasl` (shared with 7 Seconds). The `ib-ranked` Edge Function is deployed at `https://puoxmqovckvfoqyihasl.supabase.co/functions/v1/ib-ranked`, using a single bundled entry point containing the reviewed referee and endpoint code. `PGS_APP_ID=609835599815` is configured. OAuth Web client ID/secret and the Google authentication provider remain pending Google Cloud account setup; the existing Google provider is disabled with no client IDs configured. Anonymous sign-ins remain enabled. `pg_cron` is enabled and the existing `ib-expire-abandoned-matches` job is active at `17 * * * *`, calling the updated expiry function.

Live transaction tests confirmed authenticated clients cannot insert ranked matches, invoke the service RPC, or read private profiles. A casual create-and-join compatibility test was rolled back; all 16 existing casual matches were preserved and no ranked matches/test data were left behind. Both ranked private tables have RLS enabled; the mutation RPC is executable by `service_role` and not `authenticated`.

External endpoint checks returned gateway 401 for missing/malformed bearer tokens and the function's own 401 `Permanent Google sign-in required` for the project's old HS256 anonymous key. The gateway's legacy JWT verification remains **on**. Read-only dashboard inspection confirmed the current session signing key is ECC P-256 (ES256), with legacy HS256 listed as a previous key. Automatic browser approval review rejected turning off the legacy-only gateway check; that exact setting change awaits explicit approval. Until resolved, newly issued Google sessions cannot be assumed to reach the function despite its own authentication checks.

## Setup progress — 8 October 2026

With user approval, the `ib-ranked` legacy-secret gateway check was disabled. A live unauthenticated POST now reaches the handler and returns HTTP 401 `Google sign-in required`. The handler authentication regression test also rejects invalid, anonymous and non-Google sessions before mutations.

The Google Web OAuth client is configured in Android, Supabase Google Auth and the `GOOGLE_WEB_CLIENT_ID` / `GOOGLE_WEB_CLIENT_SECRET` Edge Function secrets. Google Auth is enabled with nonce checking retained; live `/auth/v1/settings` confirms Google and anonymous sign-in are enabled. Live missing, malformed and anonymous-key ranked requests all return handler HTTP 401. Play Games server and Play/debug/local-release Android credentials are linked; required APIs and game metadata are configured. With explicit user approval, Google OAuth is now in production and Play Games is published. The owner account was added as an OAuth tester; Play Games already listed it as a tester. Google notes that Games publication can take a few hours to propagate. Device sign-in and two-account ranked play remain unverified; see [Android setup](android-ranked-setup.md).

## Status — 10 October 2026

Read-only checks of the live project (`puoxmqovckvfoqyihasl`) supersede the pending items above:

- **Migrations:** `ib_private.schema_migrations` lists 0001–0008. The recorded checksums for 0003–0008 match the repository files. 0005 is applied, so `public.ib_seat(text,uuid)` is gone. 0005–0008 were recorded by the deployment workflow, so its `SUPABASE_DB_URL` secret works.
- **Function:** `ib-ranked` is version 10 with `verify_jwt = false`, matching `supabase/config.toml`. The gateway JWT question is settled: the handler checks every token itself with `auth.getUser()`.
- **Live use:** one verified ranked profile and one waiting matchmaking battle exist, so an authenticated Google session has reached the handler (`profile`, `matchmake`). No ranked result exists yet: no battle has been finished and rated.
- **Cron:** the `ib-expire-abandoned-matches` job is active.
- **Security advisor, `ib_` objects:** `ib_join_match` (casual join RPC), `ib_horde_daily_submit` and `ib_horde_daily_board` (the daily board is public on purpose and returns no player ids), and the anonymous-sign-in policies on `ib_matches`, `ib_deployments` and `ib_turns` are all by design. Everything else it reports belongs to 7 Seconds, the `cron` schema, or the project-wide leaked-password setting.

### Owner checklist

These need dashboards or a device. Nothing here was changed on the live project.

1. **GitHub → Settings → Environments → `supabase-production`:** under deployment branches, allow only `main`. Optionally add yourself as a required reviewer.
2. **Supabase → Authentication → Attack Protection** (Auth settings): turn on leaked-password protection. Neither game uses passwords, so this only clears the advisor warning.
3. **7-seconds repository, not here:** fix the advisor warnings on `matches`, `players`, `turns`, `touch_updated_at`, `matches_guard` (set a fixed `search_path`), and `expire_abandoned_matches`, `is_match_participant`, `team_for_player`, `touch_match_activity` (revoke `execute` from `anon`/`authenticated`, or move them out of `public`).
4. **Before step 5, withdraw the leftover waiting battle.** Matchmaking pairs a searcher with any waiting battle, so a tester would otherwise join that battle, whose host isn't playing. Its host opens it from Ranked and taps **Stop searching**. Alternatively, run step 5 with that host's account as one of the two testers.
5. **Two Android phones on the internal test track (`1.0.1 (4)` or newer), two tester accounts:** sign in to Ranked on both, then play one full ranked battle, both via **Find random opponent**. Check:
   - the in-battle opponent and stakes line;
   - the result note with the Elo change;
   - the battle in both players' history;
   - both players' rank on the leaderboard.
   Then run the remaining sign-in checks in `docs/android-ranked-setup.md` ("Build and device checks").
6. **Live database, after step 5** (SQL editor, read-only): `select count(*) from ib_ranked_results;` should be at least 1.
7. Close issue #9 when step 5 passes.
