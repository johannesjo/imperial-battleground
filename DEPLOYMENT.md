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
that artifact to Pages. `vite.config.ts` retains the `/imperial-battleground/`
base path. No deployment secrets are required for Pages.

Local verification:

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
bun run build
```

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

Install Node.js 22+, Bun 1.3.9, JDK 21, and Android Studio with Android SDK 36.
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
font-service requests remain. This does not mean gameplay moves or replays are uploaded. The policy
includes the store support email as a private contact channel.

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

## Privacy review before online multiplayer

Online multiplayer is planned, not implemented in this release. Before enabling
it, including through a GitHub Pages update consumed by existing Android apps:

- Inventory the implemented data flows: match/session identifiers, commands,
  results, authentication, logs, and any optional profiles, chat or notifications.
  State what servers, providers and opponents receive. If using WebRTC, test and
  disclose opponent IP exposure and STUN/TURN processing; a relay fallback does
  not by itself guarantee that an opponent cannot learn an IP address.
- Select only necessary data, document purposes and applicable legal bases,
  providers/regions and transfer safeguards, and enforce retention/deletion
  rules for live records, logs and backups. Do not copy provider retention
  numbers without checking the deployed configuration and agreement.
- Verify encrypted transport, session authorization and access controls. Treat
  anonymous or pseudonymous account IDs as potentially personal data. If
  accounts are introduced, review Play's in-app and web account-deletion rules;
  if communication/content is introduced, review reporting and moderation rules.
- Update the public and in-app policy and Play Data safety before deployment;
  review target audience and IARC answers if user interaction/content changes.
  Test the deployed release, deletion controls and any required notices/choices.

The 7-seconds policy is a comparison, not a template: its current local source
uses anonymous Supabase authentication and stored asynchronous matches, while
its policy says there are no accounts or server-stored game data. Borrow the
local/online distinction, not those claims. Imperial's backend has not yet been
selected; this checklist does not imply use of Supabase or WebRTC.

The policy's support-correspondence retention criterion must be reflected in
inbox handling. Before publishing, confirm the email provider and actual
retention practice. The policy states legitimate interest as the basis for
developer-arranged hosting, separately from the support-email basis. A provider
privacy link does not replace the developer's own obligations. Cinzel is now
self-hosted (`public/fonts/`, SIL OFL), which removed the Google Fonts request.
Still open: a postal address for the controller if required, and a concrete
support-email retention period once the inbox practice is confirmed. After policy edits, rebuild the Android/itch artifacts
so their bundled copy matches the website.
