# Deployment

This project follows `7-seconds`: GitHub Actions publishes the web game to GitHub
Pages, and a Capacitor Android shell opens that hosted game over HTTPS.

- Website: https://johannesjo.github.io/imperial-battleground/
- Android application ID: `io.github.johannesjo.imperialbattleground`
- App name: **Imperial Battleground**
- Capacitor: **8.1.0**, matching the reference project

The Android app requires an internet connection. Web updates become available
through the hosted site without a new Android release; changes to the native shell
or Capacitor configuration require rebuilding and distributing the Android app.
The copied `dist` assets are not an automatic offline fallback when `server.url`
is configured. This hosted-site configuration intentionally mirrors `7-seconds`;
Capacitor normally recommends bundled assets for production apps.

## GitHub Pages

The repository's Pages source is already set to **GitHub Actions**. The workflow
in `.github/workflows/deploy.yml` runs on pushes to `main`, or can be run manually
from the Actions tab after the workflow is committed and pushed.

It installs the frozen Bun lockfile, typechecks, tests, builds `dist`, and deploys
that artifact to Pages, then `scripts/check-site.ts` confirms the live site serves
the game. `.github/workflows/site-health.yml` runs the same check every six hours,
so a site that stops serving (for example Pages unpublished because the repository
became private on a plan without private Pages, which makes deploys fail with
`422 Validation Failed`) fails a run and emails the owner.

If the site can't load, the Android app shows `public/offline.html` from the APK
(`server.errorPath`) with a retry button instead of a blank 404. That page must
stay self-contained: Capacitor serves only that one file locally. `vite.config.ts` retains the `/imperial-battleground/`
base path. No deployment secrets are required for Pages.

Local verification:

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
bun run ranked:check
bun run build
```

`bun run ranked:check` fails when `supabase/functions/ib-ranked/referee.js` no longer
matches the game code it bundles; regenerate it with `bun scripts/build-ranked-referee.ts`
and commit the result. The script sorts the bundle's export list, so any Bun version builds the same file. `.github/workflows/ci.yml` runs
these checks, and the SQL tests, on every pull request.

## Supabase backend

`.github/workflows/supabase.yml` deploys the online backend whenever files under
`supabase/` (or the workflow and its migration runner) change on `main`. It runs
the same checks as the Pages build in a job without secrets, then, only for
`main` (manual runs from other branches stop after the checks):

1. **Applies migrations** with `scripts/apply-migrations.ts`: every
   `supabase/migrations/NNNN_*.sql` the database hasn't run yet, in order, each
   in one transaction together with its history row in
   `ib_private.schema_migrations` (a schema the Data API doesn't expose). The
   live project's history is complete through 0008 (10 October 2026), so the
   runner applies only newer files. On a database without the history, the first run
   records migrations applied by other means (detected by an object each one
   creates) and applies the rest. Applied migrations are immutable: editing one
   fails the run with a checksum error, so add a new migration instead. Files
   may not contain psql meta-commands or their own `begin`/`commit`. A failing
   migration rolls back completely and stops the deployment.
2. **Deploys `ib-ranked` and `ib-notify`** with the Supabase CLI (pinned version), only after
   their migrations succeeded. A re-run after a failed deploy skips the applied
   migrations and retries the deploy.

**Turn alerts** (`0013_turn_alerts.sql`, `ib-notify`) stay inert until their one-time setup: a
Firebase project and `android/app/google-services.json`, the `FCM_SERVICE_ACCOUNT` and
`IB_NOTIFY_SECRET` function secrets, two Vault entries, and an Android build that includes the
`TurnAlerts` plugin. See `docs/turn-alerts.md` ("Owner setup").

**Rules versions.** A rule change that alters battle outcomes (the
`rules-version` test flags it) ships as one change with:

1. `RULES_VERSION` in `src/types.ts` bumped, and the test's `GOLDEN` updated.
2. The referee rebuilt: `bun run ranked:bundle`.
3. A new migration ending every older battle in play, with no rating change.
   Old matches can't be verified under the new rules. Keep matches already on
   the new version (`N`): the web client can deploy before the migration runs.
   Without the `set_config` line, the ranked write guard refuses the update and
   the deploy stops:

   ```sql
   select set_config('ib.ranked_write', 'on', true);
   update public.ib_matches set status = 'abandoned'
    where status in ('open', 'active') and initial_state->'rules' is distinct from 'N'::jsonb;
   ```

   Compare as JSON: casual clients write `initial_state`, so a cast could fail on
   a malformed stamp and stop the deploy. A missing stamp is version 1.
4. The itch.io build re-uploaded (it is a manual, otherwise stale client).

Matches carry their rules version in `initial_state`; clients and the referee
refuse other versions with a clear message. See `docs/online-play.md` ("Rules
versions").

**Daily March leaderboard** (`0006_horde_daily.sql`) needs only its migration:
no function, cron job or setting. A web client deployed before the migration
shows the board as out of reach and records nothing, then works once it runs.
See `docs/online-play.md` ("Daily March leaderboard").

**Opponent names and pictures** (`0012_player_identity.sql`) need the migration
before the `ib-ranked` deploy saves Play Games avatars (the workflow keeps that
order). Clients and the function both carry on without names until it runs.

Each secret is given only to the step that uses it, and the deploy job installs
no dependencies. The Pages workflow ships the web client independently, so
keep new clients tolerant of an older `ib-ranked` (as they are today) or
deploy the backend first.

Production uses the dedicated Supabase project `vkludfsfmqsrvbdakkbf`
(`imperial-battleground-production`). Never use 7 Seconds' project or database
credentials. The custom migration runner maintains `ib_private.schema_migrations`
for both fresh databases and deployments originally initialized by hand.

Add two repository (or `supabase-production` environment) secrets under
**Settings → Secrets and variables → Actions**:

| Secret | Value |
| --- | --- |
| `SUPABASE_DB_URL` | Imperial's project → **Connect** → **Session pooler** connection string, with its database password percent-encoded. GitHub runners have no IPv6, so the direct `db.<ref>.supabase.co` host does not work. |
| `SUPABASE_ACCESS_TOKEN` | A personal access token from Supabase **Account → Access Tokens**, used to deploy the function. |

Without them the workflow fails at "Check deployment secrets". Restrict the
`supabase-production` environment's deployment branches to `main` as a second
guard. To review
first, run the workflow manually from the Actions tab with **dry run** checked:
it lists pending migrations and changes nothing. For approval before each
deployment, add required reviewers to the `supabase-production` environment.

Local equivalent: `SUPABASE_DB_URL=… bun run db:migrate -- --dry-run`, then
without `--dry-run`, then `supabase functions deploy ib-ranked --project-ref
vkludfsfmqsrvbdakkbf`.

## itch.io

- Game: https://johannesjo.itch.io/imperial-battleground
- Editor: https://itch.io/game/edit/5114545

The browser release uses a separate build with relative asset paths:

```sh
bun run typecheck
bun test
bun run build --base=./ --outDir=/tmp/imperial-battleground-itch
(cd /tmp/imperial-battleground-itch && zip -r /tmp/imperial-battleground-html5.zip . -x '*.md')
```

Upload the ZIP in the itch.io editor and mark it **This file will be played in
the browser**. Use HTML, Released, $0 or donate, click to launch in fullscreen,
mobile friendly, and portrait orientation. The listing uses the existing store
icon and four screenshots, Strategy genre, and comments. Disclose AI-generated
graphics and code. This build does not change the GitHub Pages base path.

## Android builds

Install Node.js 22+, Bun 1.3.9 (see `.bun-version`), JDK 21, and Android Studio with Android SDK 36.
Set `ANDROID_HOME` to your SDK directory, or create an ignored
`android/local.properties` containing `sdk.dir=/absolute/path/to/Android/Sdk`.
The checked-in Gradle wrapper supplies Gradle 8.14.3.

```sh
bun install --frozen-lockfile
bun run cap:sync   # Build the web game and sync the Android project
bun run cap:open   # Open Android Studio
bun run cap:apk    # Build a debug APK for device testing
bun run cap:build  # Build a signed release Android App Bundle
```

Artifacts:

- Debug APK: `android/app/build/outputs/apk/debug/app-debug.apk`
- Release bundle: `android/app/build/outputs/bundle/release/app-release.aab`

The APK can be installed on a test device. Upload the signed AAB through Google
Play Console when the app listing and release are ready. These commands do not
publish to Google Play or push anything to GitHub.

## Release signing

A dedicated release key and signing configuration were generated locally during
setup, separately from `7-seconds`:

- `android/keystores/imperial-battleground-release.keystore`
- `android/keystore.properties`

Both are ignored by Git. **Back up both files securely before the first published
release.** A fresh clone needs these files restored to build with the same signing
identity. Do not generate a replacement key for an existing published app.

For an entirely new signing identity, generate the key interactively:

```sh
mkdir -p android/keystores
keytool -genkeypair -storetype PKCS12 -keyalg RSA -keysize 2048 -validity 10000 \
  -alias imperial-battleground \
  -keystore android/keystores/imperial-battleground-release.keystore
cp android/keystore.properties.example android/keystore.properties
```

Fill in the private signing properties locally. The `storeFile` path is relative
to `android/`. Release builds fail without signing configuration; debug builds do
not require the release key. Never commit signing keys, passwords, or SDK paths.

## Android updates

Before each new Play release, update `version` in `package.json` and increase
`versionCode` in `android/app/build.gradle`. Android's `versionName` is read from
`package.json`, so it cannot drift from the package version. Then run
`bun run cap:build` and upload the resulting signed AAB.

For a repository rename or different hosting URL, update both `vite.config.ts`
and `capacitor.config.ts`, redeploy the website, and rebuild the Android shell.

References: [Capacitor configuration](https://capacitorjs.com/docs/config) and
[Android workflow](https://capacitorjs.com/docs/android).

## Play Console status

The app has been created in **The Front End** developer account:

- [App dashboard](https://play.google.com/console/u/0/developers/8411617741142453287/app/4972430070398225754/app-dashboard)
- [English store listing](https://play.google.com/console/u/0/developers/8411617741142453287/app/4972430070398225754/store-listings/default/edit)
- [Internal-test release](https://play.google.com/console/u/0/developers/8411617741142453287/app/4972430070398225754/tracks/4700723058773755997/releases/1/details)
- [Tester opt-in](https://play.google.com/apps/internaltest/4700723058773755997)

Version code 1 / version 1.0.0 was published to the internal test track on
2026-10-06. The track is active and the existing “Ich Liste Test” tester list is
enabled. Eligible testers must join through the opt-in link. Google currently
uses the temporary package-based app name with an “unreviewed” suffix.
No production release has been submitted.

The English listing is saved and marked ready for review. It includes the
description, 512px icon, 1024×500 feature
graphic, and four 540×960 gameplay screenshots. Source assets and copy are in
`store-assets/`. Category is Strategy; the support email matches `7-seconds`, with
this game's GitHub repository as its website.

Production preparation on 2026-10-07 uses version **1.0.1 / code 3**, signed with
the existing upload key. Typecheck, all 222 game tests, release AAB/APK builds,
and Android release lint passed (0 errors, 10 existing warnings). The APK
signature was verified. Four app instrumentation tests passed on the API 36
emulator: replay save, cancel/retry, invalid filename, and render/insets after
background/resume. Run them with `cd android && ./gradlew :app:connectedDebugAndroidTest`.
These use the debug shell against the deployed game and exercise the native
bridge directly; the new web export handler still needs a check after deployment.
No physical-device test has been performed. Headless emulator screenshots were
black, so the programmatic inset checks do not replace a visual device check.

Android replay export now uses the system document picker, without storage
permissions or new dependencies. Web downloads retain their browser flow.
Deploy the web changes together with the native release: old Android shells
show an update message when asked to export instead of silently failing.

App access (unrestricted), no ads, non-government status, no financial or health
features, target ages 13–15, 16–17 and 18+, and no Advertising ID use are saved
in Play Console. The refreshed publishing overview reports two blockers:
privacy policy and Data safety.
Data safety is saved as a draft pending the public privacy-policy URL. It declares
required collection and sharing of app interactions and device/other IDs for
delivery and security, encrypted in transit. The sharing disclosure covers
provider network requests without relying on an unverified service-provider
exception. GitHub Pages logs IP addresses. The Cinzel font is self-hosted, so no
font-service requests remain. That draft predates online play: online match moves
and results are now server data, while solo replay files are not automatically
uploaded. Update the draft for the actual released data flows before submission.
The policy includes the store support email as a private contact channel.

The policy source is `public/privacy-policy.html`, linked from How to play.
Its intended public URL is
https://johannesjo.github.io/imperial-battleground/privacy-policy.html.
The policy and in-app link must be deployed before submitting for review.
The IARC terms were accepted with explicit user authorization, and the completed
questionnaire is saved. Ratings include PEGI 7, USK 12, and ESRB Everyone 10+
(mild violence). Answers cover frequent distant combat against human regiments
and mounted horses, stylized casualty reactions, no blood/gore, and a historical
war setting. Update the questionnaire if the game's content changes.
The [production draft](https://play.google.com/console/u/0/developers/8411617741142453287/app/4972430070398225754/tracks/4698068379671897541/releases/1/review)
is saved as **1.0.1 — First production release**, with bundle code 2 accepted
by Play and English release notes saved. Code 3 is built locally and must replace
that unsubmitted release before submission. Automatic approval review blocked
discarding the old release, so explicit approval is required to replace it.
The country settings contain pending additions for 177 countries/regions plus
Rest of world (178 targets), not published availability. Confirm that scope
before submission. The reviewed changes are authorized for a local commit;
publishing the policy and web fix still awaits explicit authorization to push
to `main`.
No production release has been submitted for review or rolled out.

The screenshots depict the local source used to prepare this release, while the
Android shell loads the deployed GitHub Pages website.

## Online multiplayer and Android ranked release preparation

Casual online friend matches use anonymous Supabase authentication, HTTPS and
secure WebSockets. Match participants receive game account IDs, deployments,
commands and results. Invite links permit an unused guest seat to be claimed.
The idle job marks unfinished matches abandoned after 14 days; it does not erase
records. See `docs/ranked-backend.md` and `docs/android-ranked-setup.md` for the
ranked implementation and configuration steps.

Ranked battles (invites and matchmaking) are deployed: migrations 0001–0008 and
`ib-ranked` are live, Google sign-in and Play Games are configured, and build
`1.0.1 (4)` is on the internal test track. One test account has linked a verified
profile, but no ranked battle has been finished and rated on a device yet, so the
end-to-end flow (and the Elo change it causes) is still unverified; see
`docs/ranked-backend.md` ("Owner checklist"). The UI uses Google sign-in as the
primary Supabase account and separately verifies a PGS player identity on the
server. Rankings are in Supabase, not Google Play leaderboards. Public fields
are display name, Elo, games, wins, losses and rank; Google/PGS linkage is private.
The 14-day idle timeout changes Elo after battle starts; an idle timeout
during deployment does not. Explicit resignation or profile deletion after an
opponent joins changes Elo, including during deployment. Do not promote ranked
play to production until the deployed behavior and policy agree.

Before enabling ranked play, including a web update consumed by Android shells:

- Configure and verify Google sign-in and PGS separately, including signed
  release certificates, application IDs, server-side verification, credentials
  and access controls. Test returning users, account switching and the public
  leaderboard with an unrelated account. Keep service credentials out of web
  assets and logs. Verify the actual Google profile fields retained by Supabase
  Auth; the game profile does not store Google email, avatar or OAuth tokens.
- Update Play Data safety for Google account name, email and user IDs, PGS player
  ID/display name, online game activity, public leaderboard data and SDK/network
  processing. Review whether a retained profile-picture URL entails a photos
  disclosure in the actual integration. Use account management and app
  functionality purposes, and security/fraud prevention where applicable.
  Sign-in and online activity can be optional collection only if all users can
  use the app without providing them; review any automatic PGS processing
  separately. Public leaderboard disclosure and opponent-visible match data
  need review under Google's sharing rules; do not assume a service-provider
  exception covers every recipient. Retain the hosting disclosures and verify
  encrypted transport for all SDK/backend traffic.
- Deploy the updated policy and in-app link. The web deletion request URL is
  https://johannesjo.github.io/imperial-battleground/privacy-policy.html#account-deletion.
  Enter it in Play Console's account-deletion section and test it while signed
  out. Test the in-app “Delete ranked profile” action: it removes the ranked
  profile, PGS linkage and ranked match logs, resolves matches with an opponent as
  rated resignations (including during deployment), and removes the user's ID
  from retained private result history.
  Opponents' statistics remain. The dedicated Imperial Supabase Auth account
  is not deleted by that action. Maintain an email workflow for requests
  to delete all Imperial account/data, including associated authentication data;
  do not treat profile deletion alone as completed account deletion.
- Verify retention and deletion against the deployed database, provider logs
  and backups; the 14-day timeout is not a retention limit. Confirm hosting
  regions and transfer arrangements. Test deployment access controls and account
  deletion on a device before releasing the signed Android build. Recheck app
  access instructions for review, target audience and IARC as appropriate.

Google's current guidance distinguishes
[PGS platform identity from the primary game account](https://developer.android.com/games/pgs/platform-authentication).
Use the official
[Data safety guidance](https://support.google.com/googleplay/android-developer/answer/10787469)
and [account deletion requirements](https://support.google.com/googleplay/android-developer/answer/13327111)
when completing the release declarations. These are release tasks, not claims
that Play Console or production configuration has already been changed.

The policy's support-correspondence retention criterion must be reflected in
inbox handling. Before publishing, confirm the email provider and actual
retention practice. The policy states legitimate interest as the basis for
developer-arranged hosting, separately from the support-email basis. A provider
privacy link does not replace the developer's own obligations. Cinzel is now
self-hosted (`public/fonts/`, SIL OFL), which removed the Google Fonts request.
Still open: a postal address for the controller if required, and a concrete
support-email retention period once the inbox practice is confirmed. After policy edits, rebuild the Android/itch artifacts
so their bundled copy matches the website.
