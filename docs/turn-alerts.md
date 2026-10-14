# Turn alerts

> Status: **built, not yet switched on.** Alerts start once the owner setup below is done and an
> Android build with `google-services.json` ships. Until then, every part is inert.

A push notification when an online battle (casual or ranked) starts waiting on the player, so they can
close the game between moves. Android app only, through Firebase Cloud Messaging (FCM), so it needs
Google Play services; on phones without them the game hides alerts.

## What the player sees

- **Opting in.** The first time a player waits on an online opponent (an invite nobody has joined
  yet, a sealed formation, or the opponent's turn), the game offers alerts once: **Notify me** or
  **Not now**. Notify me shows Android 13's notification prompt (older Android needs no prompt). Either
  answer is remembered on the device. The options menu has a **Turn alerts on/off** toggle; it reads
  "on" while alerts are turned on and allowed by Android. If notifications are blocked in Android settings, the
  toggle offers to open them, and alerts start once the player allows them there and comes back.
- **The alerts.** A newer alert for the same battle replaces the older one. Tapping an alert opens
  its battle once (reopening the app from recents, or after Android ended it, doesn't reopen it). It
  asks first when leaving another battle would cost something, as that battle's own way out would,
  and waits for a running animation or computer turn. While the game is open, alerts still show,
  except for the battle on screen, which updates live; the menu's battle counts refresh too.

| Moment | Who | Title · body |
| --- | --- | --- |
| Someone takes the free seat: a friend, a matchmaking opponent or an AI commander (not sent to a host who sealed while waiting) | host | Opponent joined (ranked: Opponent found) · *[name ·]* map · deploy your army |
| The opponent seals their formation before the player has | player | Your move: deploy · *opponent* has deployed · map |
| Both formations sealed; the player's still has to be revealed | player | Your move: start the battle · *opponent* is ready · map |
| The guest's reveal starts the battle; the host moves first | host | Your turn · The battle has begun · map |
| A turn is logged | the other side | Your turn · *opponent* has moved · map |

*Opponent* is the ranked opponent's Play Games name or the name a casual opponent chose, otherwise "Your opponent". Results (resignation,
timeout, a winning move) send nothing. A casual winning move does send "Your turn": the loser's game
must replay it to record the result (see `docs/online-play.md`, "End"). A ranked winning move
finishes the battle in the same transaction, so nobody is told to move. Rarely, "start the battle"
reaches the player who sealed second although their game revealed a moment later: both reveals
raced, and the next alert replaces it. The reminder exists for when that game closed before revealing.

## How it works

1. **Device registration** (`src/turn-alerts.ts`, native `TurnAlertsPlugin.java`). Firebase generates
   no token until the player opts in (`firebase_messaging_auto_init_enabled` is false). Then the app
   registers the token for every Supabase user it plays as, through `ib_push_register(token)`: the
   casual guest and, when signed in, the ranked Google account. It never signs in just for this. The
   registration is refreshed on every start and every sign-in; a replaced token is withdrawn. Turning
   alerts off withdraws the device for both sessions (`ib_push_unregister`) and deletes the token in
   Firebase. Ranked sign-out and profile deletion withdraw the ranked registration first; offline,
   sign-out can't, and the device keeps the account's alerts until it is pruned or the profile deleted.
2. **Triggers** (`supabase/migrations/0013_turn_alerts.sql`). Deferred constraint triggers on
   `ib_matches` (seat taken, turn logged) and `ib_deployments` (sealed, revealed) run at commit, read
   the battle as the transaction left it, and pick who must act. Casual writes from clients, the ranked
   referee, AI commanders and the bot-seating job all pass through them. For a player with a
   registered device, `ib_private.ib_turn_alert` posts `{player, match, kind, ranked, scenario,
   opponent}` to `ib-notify` with `pg_net`, which sends after commit. It reads the URL and a shared
   secret from the Vault. Any failure (no `pg_net`, no Vault entry, an error in the triggers
   themselves) only logs a warning: an alert can never cost a move.
3. **Sending** (`supabase/functions/ib-notify`). Checks the shared secret (`verify_jwt = false`:
   players never call it), loads the player's tokens with the service role, signs a service-account
   JWT (RS256, WebCrypto) for an hour-long Google access token, and sends one FCM v1 message per
   device: a notification (wording in `messages.ts`) plus `data: {ib_match, ib_ranked}`, Android tag
   and collapse key `ib-<match>`, channel `turns`, TTL 14 days. Tokens FCM reports as `UNREGISTERED`
   or `SENDER_ID_MISMATCH` are deleted for every player (a bare 404 deletes nothing).
4. **Receiving.** In the background Android shows the alert itself. While the game is open,
   `TurnAlertsService` passes it to `TurnAlertsPlugin`, which tells the page (`alertReceived`, so the
   menu's battle counts refresh) and shows it the same way, unless the page reported that battle as
   on screen (`setOpenBattle`).
5. **Tapping** an alert starts or resumes the app with the data as intent extras;
   `TurnAlertsPlugin` emits `alertOpened` (kept until the page listens, for cold starts) and
   `src/ui/online-play.ts` opens the battle. The last ten opened alert ids are remembered, since
   Android hands an old tap back as the task's first intent after it ended the process.

**Data and retention.** `ib_push_devices(player, token, updated_at)` is reachable only through the two
functions and the service role. A player keeps their five most recent devices. Devices unused for 60
days are pruned daily (`ib-prune-push-devices`, pg_cron); every battle ends within weeks of its last
move, so such a device has nothing left to be told. Deleting a ranked profile deletes its devices. See
the privacy policy's "Optional turn alerts" section.

## Owner setup

Nothing is sent until all of this is done; each step can be done in any order.

1. **Firebase project.** In the [Firebase console](https://console.firebase.google.com/), add Firebase
   to the existing Google Cloud project `imperial-battleground` (`609835599815`), the one Play Games
   uses. Add an Android app with package `io.github.johannesjo.imperialbattleground`; the SHA-1
   fingerprints in `docs/android-ranked-setup.md` are optional for FCM. Download
   `google-services.json` into `android/app/` and commit it: it holds public identifiers, like the
   ones in `android/gradle.properties`. In Google Cloud → APIs & Services → Credentials, restrict
   its API key to Android apps with this package and those SHA-1s.
2. **Sender credentials.** Make sure the *Firebase Cloud Messaging API (V1)* is enabled. Create a
   service account with only the *Firebase Cloud Messaging API Admin* role (rather than using the
   broader `firebase-adminsdk` account), create a JSON key for it, and store it as an Edge Function
   secret. Delete the local key file afterwards:

   ```sh
   supabase secrets set --project-ref puoxmqovckvfoqyihasl FCM_SERVICE_ACCOUNT="$(cat fcm-key.json)"
   ```

3. **Trigger secret.** Pick a random secret and give it to both the function and the Vault (SQL
   editor), together with the function URL:

   ```sh
   secret=$(openssl rand -hex 32)
   supabase secrets set --project-ref puoxmqovckvfoqyihasl IB_NOTIFY_SECRET="$secret"
   ```

   ```sql
   select vault.create_secret('<the same secret>', 'ib_notify_secret');
   select vault.create_secret('https://puoxmqovckvfoqyihasl.supabase.co/functions/v1/ib-notify', 'ib_notify_url');
   ```

   To rotate it, set both again (`vault.update_secret` for the Vault entry).
4. **Backend deploy.** Merging to `main` applies migration 0013 and deploys `ib-notify`
   (`.github/workflows/supabase.yml`). `pg_net`, the Vault and pg_cron are already enabled on the live
   project (checked 14 October 2026).
5. **Android build.** With `google-services.json` in place, bump `versionCode`, build
   (`bun run cap:build`) and ship through a test track. Without the file the build still succeeds,
   with alerts unavailable, and the game hides every alert control. Installed shells older than this
   build lack the plugin and also hide them. Web deploys alone cannot add alerts to installed apps.
6. **Play Console.** Update Data safety for the FCM token (device or other IDs, app functionality,
   optional), and publish the updated privacy policy with the web client.

## Verifying

- `bun test src/__tests__/turn-alerts.test.ts` (client: opting in, declining, blocked notifications,
  token rotation, turning off, ranked sign-out) and `src/__tests__/turn-alerts-edge.test.ts` (the Edge
  Function: secret check, the signed service-account JWT, the FCM message, dead tokens, wording).
- `IB_RANKED_SQL_TEST=1 bun test src/__tests__/ranked-sql.test.ts` ("turn alerts") runs the triggers
  with stand-ins for `pg_net` and the Vault: every moment in the table above for casual and ranked
  battles, AI seating, nothing from a rolled-back transaction or a ranked winning move, moves that
  still succeed when `pg_net` or the secret is missing, device limits, pruning, and client access.
- On devices, after the setup: with alerts on, close the game on phone A and play a move on phone B;
  A should show "Your turn" and open the battle when tapped, both from the background and after the
  app was swiped away. Check that a second move replaces the first alert, that nothing appears while
  the game is open, that turning alerts off stops them, and that Android 13's permission prompt
  appears once. Requests and responses are in `net._http_response` and the function's logs.

## Not included

- Browser Web Push (the GitHub Pages and itch.io builds): the server side would only need another
  sender, but a service worker and VAPID keys are not set up.
- Alerts for results, or reminders before the 14-day idle limit.
