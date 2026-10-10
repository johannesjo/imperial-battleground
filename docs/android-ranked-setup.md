# Android ranked sign-in setup

Ranked play requires a new Android build containing the `RankedIdentity` Capacitor
plugin, a configured Supabase Google provider, and server verification of a Google
Play Games profile. Existing installed shells and browser builds cannot enable
ranked play from a website update alone.

## Google Cloud and Play Console

1. Use the Google Cloud project linked to this game's Play Games Services setup.
   Configure the OAuth consent screen and add test users while it is in testing.
2. Create Android OAuth credentials for package
   `io.github.johannesjo.imperialbattleground` and each signing certificate used for
   testing/distribution. Google Play installs use the **app signing certificate**
   SHA-1 from Play Console's App integrity page, which may differ from the upload
   key. Local debug installations need their debug certificate SHA-1.
3. Create a **Web application** OAuth client. Its public client ID is the audience
   for Google account sign-in and the Play Games server code. Keep its secret on
   the server. Configure this same client as a **Game server** credential in Play
   Console > Play Games Services > Setup and management > Configuration.
4. Add the matching Android credential to the Play Games configuration. Copy the
   numeric Play Games project/application ID. This is not the Android package name
   or the Google Cloud project name.
5. Add test accounts in Play Games Services > Setup and management > Testers, and
   enroll them in the app's internal/closed test track. OAuth test users, Play
   Games testers, and app-track testers are separate lists. Publish the Play
   Games configuration when ready for production.

Google documents [Android Play Games setup](https://developer.android.com/games/pgs/android/android-start),
[server credentials](https://developer.android.com/games/pgs/android/server-access),
and [Credential Manager sign-in](https://developer.android.com/identity/sign-in/credential-manager-siwg-implementation).

## Android build configuration

The public Play Games application ID and Web OAuth client ID are pinned in
`android/gradle.properties`. Both can be overridden with Gradle project properties
for another Google project:

```properties
rankedGoogleWebClientId=YOUR_WEB_CLIENT_ID.apps.googleusercontent.com
rankedPlayGamesAppId=609835599815
```

Do not add client secrets, Supabase service-role keys, or signing passwords to
these properties or Android resources. If either public value is missing,
`isAvailable()` returns false and the Play Games SDK initialization provider is
disabled. Configured builds use Play Games' standard startup authentication;
primary Google account sign-in opens only after the player requests ranked play.

The SDKs are pinned in `android/app/build.gradle`. The bridge uses Credential
Manager for the player's Google account and Play Games Services v2 for the linked
gaming profile. These are separate identities; the server must enforce one
verified Play Games profile per ranked account.

## Supabase and backend

Enable the Google Auth provider with the web OAuth client ID and secret. Keep
nonce verification enabled. Supply the same web client ID/secret to the backend's
Play Games code exchange configuration; see [ranked backend setup](ranked-backend.md)
for the `ib-ranked` function and its server-only environment variables.
Configure the Supabase callback URI on
the web OAuth client if using any browser OAuth flow. The native ID-token flow
does not redirect to that URI. See [Supabase Google authentication](https://supabase.com/docs/guides/auth/social-login/auth-google).

The native contract is:

```ts
isAvailable(): Promise<{ available: boolean }>
signIn(): Promise<{ idToken: string; nonce: string; serverAuthCode: string }>
```

For every attempt native code generates 32 random bytes, encodes them as URL-safe
base64 without padding, and sends the **SHA-256 lowercase hexadecimal digest** of
that string as Google's nonce. The returned `nonce` is the **original string**.
Pass it unchanged to
`supabase.auth.signInWithIdToken({ provider: 'google', token: idToken, nonce })`.
This hashing convention follows the Supabase provider's nonce validation.

Send `serverAuthCode` immediately to the authenticated backend over HTTPS. It is
single-use. The backend exchanges it with Google's token endpoint and retrieves
the Play Games player using `players.get('me')`; it must also verify that the
credential belongs to this game before linking the profile. Never trust player
IDs or names submitted by JavaScript. The bridge requests no additional Play
Games profile/email scopes and does not request a refresh token. Do not persist
or log the Google ID token, server code, or nonce.

## Build and device checks

Follow [the release signing/build instructions](../DEPLOYMENT.md), increment
`versionCode`, then build and distribute a new signed AAB through a test track.
Supply the ranked Gradle properties for that build. Web deployment alone cannot
add the native plugin to installed apps.

Before production, test on a Play-enabled Android device with two allowed test
accounts: successful sign-in and verified profile linkage, cancellation of both
Google and Play Games prompts, missing Play Games profile, interrupted sign-in,
and switching accounts. Confirm rejected/reused server codes and attempts to link
an already-linked Play Games profile cannot access another ranked account. Also
confirm an unconfigured build opens without Google/Play Games prompts and hides
ranked sign-in. Debug/release compilation can run without production OAuth values;
successful live authentication requires the Console setup above.

## Live setup — October 7, 2026

Historical snapshot; the October 8 update below supersedes the pending items.

The dedicated Google Cloud project `imperial-battleground` has been created and
linked to this app in Play Games Services. Its project/application ID is
`609835599815`. The OAuth branding draft is prepared for Imperial Battleground
with an external test audience. Google requires acceptance of its API Services
User Data Policy before OAuth setup can be completed; this step is pending.
OAuth clients and the Android public client-ID configuration are not yet active.

The app ID is now recorded in `android/gradle.properties`; the missing web client
ID keeps native ranked identity and Play Games SDK initialization disabled.
Once the web client exists, its public ID can be added as
`rankedGoogleWebClientId` in the same file without bundling its secret.

Android OAuth credentials must use package
`io.github.johannesjo.imperialbattleground` with the certificate for each install:

| Install source | Public certificate SHA-1 |
| --- | --- |
| Google Play app signing | `68:4F:AF:F5:5D:EE:3D:04:EA:1A:28:47:DF:53:5D:40:48:71:E4:40` |
| Local release / upload key | `F2:90:77:9C:3E:7E:CE:ED:97:66:61:D7:76:7F:40:3F:73:80:97:41` |
| This machine's debug key | `6A:86:9E:C1:B8:29:94:FA:4B:EE:8E:8F:56:6C:EA:35:48:60:E5:48` |

The Play signing fingerprint comes from the downloaded Play Console
`deployment_cert.der`; the debug fingerprint was read from the local standard
Android debug keystore. Debug fingerprints differ across development machines.

## Setup progress — 8 October 2026

Google OAuth clients are created and linked to Play Games Services:

| Purpose | Client ID (suffix before `.apps.googleusercontent.com`) |
| --- | --- |
| Web / ranked server | `609835599815-uila5tfo1s7iap8d9v902jc2tc6jaam5` |
| Google Play signing | `609835599815-v7c176jd9421co07v3qqaeeeuu5ug0o9` |
| Local release signing | `609835599815-o7mloq39jqo7njc2k1jd8fvhce948d6l` |
| Local debug signing | `609835599815-77vtbm76ku52q4nv8c95vfhvnvdnfov9` |

The Web client public ID is configured in `android/gradle.properties`. Its secret
is stored in Supabase Google Auth and Edge Function secrets, with a private local
backup under `~/.config/imperial-battleground/` (mode 600); it is not in Git or the
Android bundle. Google Auth is enabled with nonce checking retained, and casual
anonymous authentication remains enabled.

Play Games Services and Management APIs are enabled. The server and all three
Android credentials are saved. The description, Strategy category, existing app
icon and feature graphic are saved.
OAuth branding includes the public game homepage, privacy policy and authorized
`johannesjo.github.io` domain. With explicit user approval, Google OAuth was
switched to production and the Play Games project was published. The console
confirms `In Produktion` for OAuth and
no remaining changes to publish for Play Games. The existing Play Games tester
was also added to the separate OAuth tester list before publication. Google notes
that Play Games publication can take a few hours to propagate.

Signed version-code 4 APK and AAB builds succeeded, alongside the debug build,
TypeScript validation and the full unit suite (247 passed, 3 Docker SQL tests
skipped). Release artifacts are at
`android/app/build/outputs/apk/release/app-release.apk` and
`android/app/build/outputs/bundle/release/app-release.aab`. The AAB was published
to Google Play's internal test track as `1.0.1 (4) — Ranked sign-in test`; the
console confirms it is available to internal testers. The existing tester list
remains selected. Eligible testers can opt in at
https://play.google.com/apps/internaltest/4700723058773755997.
Google says availability usually propagates within an hour, sometimes longer.
The hosted GitHub Pages game was checked and already
contains the ranked menu, native identity bridge and ranked endpoint integration.
No Android device is connected; real Google/Play Games
sign-in and a two-account ranked battle still require device verification.

## Status — 10 October 2026

One tester account has signed in and linked a verified Play Games profile on the
live backend, so sign-in reaches `ib-ranked`. No ranked battle has been finished
yet. The device checks above and one full two-account battle remain; the exact
steps are in [ranked backend setup](ranked-backend.md) ("Owner checklist").
