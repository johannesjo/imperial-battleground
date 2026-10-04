# Android ranked invites

Ranked games use a verified Play Games display name and our own Elo leaderboard. There is no Google leaderboard and no random matchmaking. Casual online play remains anonymous and follows its existing protocol.

## Setup

1. Apply `supabase/migrations/0001_online_matches.sql` and then `0002_ranked_matches.sql` to the intended Supabase project. These tables use the `ib_` prefix; do not replace shared authentication tables. Migration 0002 is applied once by the migration runner. Do not rerun migration 0001 after 0002: its original casual trigger setup would replace the ranked/casual trigger split.
2. Enable Google's Supabase authentication provider and native ID token sign-in. Configure the Google Web OAuth client used by the Android plugin and allow the appropriate native Android client audience, following Supabase's Google provider settings. Keep anonymous sign-ins enabled for casual play.
3. Configure Play Games Services for the Android app/signing certificates, enable the Google Play Games Services API, and link a game-server credential using that same Web OAuth client. Publish the Play Games configuration or add authorized test accounts before testing.
4. Configure Edge Function secrets: `GOOGLE_WEB_CLIENT_ID`, `GOOGLE_WEB_CLIENT_SECRET`, and `PGS_APP_ID`. Supabase provides `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`; the service key and OAuth client secret never belong in the client bundle. The Web client ID and numeric PGS application ID are public configuration.
5. Run `bun scripts/build-ranked-referee.ts` after changing game rules or the referee. Commit the generated `supabase/functions/ib-ranked/referee.js` alongside source changes. It bundles the current deterministic rules for the Deno deployment boundary.
6. Deploy with `supabase functions deploy ib-ranked`. `supabase/config.toml` currently retains the gateway's legacy JWT check to match the deployed setting; the function also verifies every bearer token through `auth.getUser()` and rejects anonymous/non-Google accounts. The current project's ES256 signing key is incompatible with a legacy-secret-only gateway; changing that exact setting is pending explicit user approval. Deploy rules and the matching client version together; rule compatibility across app versions is not implemented.
7. Enable `pg_cron` if hourly expiration is wanted. The original migration schedules `ib_expire_abandoned_matches`; if cron was enabled afterward, rerun only its cron-scheduling block, not the entire original migration. Without cron, an authenticated mutation also resolves an expired match.

Native Google sign-in exchanges an ID token plus nonce for a permanent Supabase session. The client uses separate persisted sessions for ranked Google authentication and casual anonymous authentication. Play Games provides a short-lived server authorization code; the client sends it once to the profile endpoint. The function exchanges it for a temporary access token, calls the configured application's `verify` endpoint and `players/me`, and binds the verified Play Games player ID uniquely to the authenticated Supabase user. The Play Games account can differ from the Google login account; once bound, neither account can be rebound to another profile. Google tokens, email addresses, and avatars are not stored in ranked profile tables. The shared Supabase authentication service still maintains its Google login identity.

Google documents the [server authorization exchange](https://developer.android.com/games/pgs/android/server-access) and [application verification](https://developers.google.com/games/services/web/api/applications/verify).

## Endpoint

POST `/functions/v1/ib-ranked` with the Supabase access token in `Authorization: Bearer …` and JSON `{action,...parameters}`. Errors use a non-2xx response with `{error:string}`; invalid actions use 400/409, and transient backend failures use 503 so turn submissions can retry. Every action requires a permanent Google session. A verified profile is required for game mutations. The client uses participant RLS and Realtime subscriptions to read `ib_matches`, `ib_deployments`, and `ib_turns` afterward. Do not use casual write operations for ranked games.

| Action | Parameters | Response |
|---|---|---|
| `profile` | `serverAuthCode` | `{profile}` |
| `me` | none | `{profile:null\|profile,matches:[raw match rows]}` |
| `leaderboard` | none | `{players:[profile]}` |
| `create` | `scenario` (integer 0–2) | `{match:raw match row}` |
| `join` | `id` | `{match}` |
| `commit` | `id,seat,commitHash` | `{match}` |
| `reveal` | `id,seat?,formation,salt` | `{match}` |
| `turn` | `id,index,turn:{seat,commands,fingerprint}` | `{match}` |
| `resign` | `id` | `{match}` |
| `deleteProfile` | none | `{deleted:true}` |

Public `profile` fields are `display_name,rating,games,wins,losses`; no Google/Play Games/Supabase identifiers appear in the leaderboard. Only players with at least one rated result appear there. `me.matches` includes the latest 30 owned ranked matches, including recent results, for recovery on another device. The match row includes `ranked:true`. Participant match rows contain Supabase participant UUIDs as required by the existing online protocol. Profile names come exclusively from Google's verified Play Games response. The client should render them as text.

Creating a room reuses the caller's unjoined room for that scenario, making lost-response retries safe. A player can create a new room only while they have fewer than ten open/active rooms. The host is Blue and moves first. Invite IDs are six uniformly sampled characters, and joining requires possession of the invite. Existing participants can rejoin safely. There is no open-room listing. Invite URLs must include the client's ranked marker so the correct session/protocol is selected before joining.

Both players must commit before either reveals. Reveals must match the salted SHA-256 commitment and legal deployment rules. The service creates the initial state, replays the entire durable log, validates the proposed complete turn against the shared rules, and computes the winner. A service-only SQL RPC locks the match, compares its status/turn index, and appends the turn transactionally. Repeated identical commits/reveals/turns are safe; conflicting retries are rejected. Ranked writes through the casual RPC, ordinary table writes, and changing the ranked flag are blocked by database guards. Clients cannot publish a ranked result or choose a rating delta.

Elo begins at 1200, uses K=32 and the standard expected-score formula, and rounds the host's delta to the nearest integer; the guest receives its negative. Finishing locks both profiles in UUID order and inserts a unique per-match result before changing ratings, so retries cannot rate a game twice. Any active resignation awards the opponent a rated win, including during deployment. An unjoined invite can be abandoned without a result. After 14 days without activity, an active battle whose two formations were revealed awards a rated win against the player whose turn is due; stalled deployment/open invites expire without ratings.

`deleteProfile` resolves active ranked matches as resignations, deletes the user's ranked profile (including the private Play Games binding) and all ranked matches/deployments/turn logs involving them, and clears their UUID from retained private result records. Opponents retain their earned rating/statistics and their own identifier in those private results. This endpoint does not delete casual match data or the shared Supabase authentication account. It intentionally does not use `auth.admin.deleteUser`, because this project can host other applications. Recreating a deleted game profile starts fresh; no hidden identity tombstone is retained.

## Verification

- `bun test src/__tests__/ranked-edge.test.ts` exercises the actual Edge handler with mocked transport, covering transient errors, permanent validation failures, expired turn acknowledgments and JSONB retries.
- `bun test src/__tests__/ranked-referee.test.ts` checks server initial states, commitment validation, illegal formations and authoritative turn replay.
- `IB_RANKED_SQL_TEST=1 bun test src/__tests__/ranked-sql.test.ts` runs both migrations against a disposable PostgreSQL 16 Docker container (no network, ports or host mounts). It checks client write rejection, casual compatibility, private profile access, ordered/idempotent turns, exactly-once Elo, expiration and profile deletion. Requires local Docker access and the `postgres:16-alpine` image.
- `bun run typecheck` and the full existing unit suite verify client compatibility.

Google/Play Games credential exchanges and deployed Supabase/Realtime behavior require configured credentials and a physical Android device or suitable Play-enabled emulator. No remote migration or function deployment is performed by these tests. Play Games profile verification establishes the account and application association; device attestation and protection against collusion/alternate accounts are outside this implementation.

## Live setup status — 7 October 2026

The reviewed ranked migration is applied to Supabase project `puoxmqovckvfoqyihasl` (shared with 7 Seconds). The `ib-ranked` Edge Function is deployed at `https://puoxmqovckvfoqyihasl.supabase.co/functions/v1/ib-ranked`, using a single bundled entry point containing the reviewed referee and endpoint code. `PGS_APP_ID=609835599815` is configured. OAuth Web client ID/secret and the Google authentication provider remain pending Google Cloud account setup; the existing Google provider is disabled with no client IDs configured. Anonymous sign-ins remain enabled. `pg_cron` is enabled and the existing `ib-expire-abandoned-matches` job is active at `17 * * * *`, calling the updated expiry function.

Live transaction tests confirmed authenticated clients cannot insert ranked matches, invoke the service RPC, or read private profiles. A casual create-and-join compatibility test was rolled back; all 16 existing casual matches were preserved and no ranked matches/test data were left behind. Both ranked private tables have RLS enabled; the mutation RPC is executable by `service_role` and not `authenticated`.

External endpoint checks returned gateway 401 for missing/malformed bearer tokens and the function's own 401 `Permanent Google sign-in required` for the project's old HS256 anonymous key. The gateway's legacy JWT verification remains **on**. Read-only dashboard inspection confirmed the current session signing key is ECC P-256 (ES256), with legacy HS256 listed as a previous key. Automatic browser approval review rejected turning off the legacy-only gateway check; that exact setting change awaits explicit approval. Until resolved, newly issued Google sessions cannot be assumed to reach the function despite its own authentication checks.
