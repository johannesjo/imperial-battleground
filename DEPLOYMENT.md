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

The review submission button is disabled pending the remaining app setup:
privacy policy, app access, ads, content rating, target audience, data safety,
government apps, financial features, and health declarations.
Before public publication, complete these requirements, test the Android app
on a device, and deploy the matching web version.
The screenshots depict the local source used to prepare this release, while the
Android shell loads the deployed GitHub Pages website.
