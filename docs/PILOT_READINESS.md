# InternTrack Pilot Readiness

This is the release gate for a supervised pilot. A checked item means it was
verified against the same preview binary given to testers, not only in Expo Go.

## 1. External configuration

### Supabase Auth email

- [ ] Choose an SMTP provider and a dedicated authentication sender, such as
  `no-reply@auth.example.edu`.
- [ ] Configure SPF, DKIM, and DMARC before sending pilot invitations.
- [ ] In Supabase Dashboard → Authentication → SMTP Settings, enable custom SMTP
  and enter the provider host, port, username, password, sender email, and
  `InternTrack` sender name.
- [ ] Keep the SMTP password in Supabase only. Never add it to `.env.local`, EAS
  variables, source files, or the mobile app.
- [ ] Keep email confirmation enabled.
- [ ] Review Auth rate limits after SMTP is enabled. The hosted default service is
  limited and only sends to project-team addresses, so it is not a pilot option.
- [ ] Send confirmation and recovery messages to at least Gmail, Outlook, and one
  school-managed address. Check inbox placement, link opening, and expiry.

### Redirect URLs

Confirm these native URLs are allowed in Supabase Auth:

- `interntrack://auth/callback`
- `interntrack://reset-password`

Test both from a cold app launch and while InternTrack is already open.

### EAS environments

The `preview` and `production` build profiles read their matching EAS
environments. Create these **public client values** in both environments:

```text
EXPO_PUBLIC_SUPABASE_URL
EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY
```

The publishable key is intentionally embedded in the app and protected by RLS.
Never create an EAS variable for a database password, service-role key, SMTP
password, or `sb_secret_*` key.

Verify configuration:

```sh
npx eas-cli@latest env:list --environment preview
npx eas-cli@latest env:list --environment production
npx expo config --type public
```

### Release configuration checks

Every EAS Android build runs `scripts/verify-release-env.mjs` before installing
dependencies and stops if either Supabase public value is missing, malformed, or
points at localhost. CI also runs `npx expo prebuild --platform android` followed
by `npm run verify:android`; that check fails if backup is enabled, a legacy
storage or overlay permission is actually requested, the Android 13+ reminder
permission is missing, or the WorkManager R8 keep rule is gone. The checked-in
`android/` directory is a stale artifact — never build a release from it.

The `production` profile builds an Android app bundle (`.aab`) for Play. The
`preview` profile still builds an installable APK for testers.

## 2. Preview build

Commit all intended pilot changes first; `eas.json` rejects dirty-tree builds.

```sh
npx eas-cli@latest build --platform android --profile preview
npx eas-cli@latest build --platform ios --profile preview
```

- Android internal distribution produces an installable APK.
- iOS internal distribution requires each tester device to be registered and a
  provisioning profile that includes its UDID.
- Disable unauthenticated access to internal build URLs in Expo project settings.
- Record the app version, native build number, commit, build URL, and tester list
  in the pilot release notes.

### Installing a new preview

Install a new preview **over** the existing app. An in-place Android update keeps
the SQLite cache; uninstalling clears it. A day labelled **Not backed up** exists
only on that phone, so wait for the label to clear — uploads retry automatically —
or tap **Sync now** on the Dashboard before uninstalling. Confirm the Dashboard no
longer shows a pending day before removing the app or moving to another device.

## 3. Real-device acceptance matrix

Run on at least one current Android device and, when available, one current iOS
device. Include a low-memory Android device if possible.

### Authentication

- [ ] Register a new non-team email and receive confirmation.
- [ ] Open confirmation from a cold launch and a warm launch.
- [ ] Sign in, force-close, reopen, and confirm session restoration.
- [ ] Sign out and verify protected screens are unavailable.
- [ ] Request recovery, open the link cold and warm, set a password, and sign in.
- [ ] Change password after re-entering the current password.
- [ ] Delete a test account from Settings and confirm it asks for the password
  before removing anything.
- [ ] On Android 13+, enable a daily reminder and confirm the permission prompt
  appears, then confirm the notification arrives at the chosen time.
- [ ] Link a legacy SQLite account using its old password and the same cloud email.
- [ ] Confirm a same-email cloud sign-in cannot claim legacy data without the old
  local password.

### Offline synchronization

- [ ] Create and edit a placement offline.
- [ ] Create, edit, and delete attendance offline.
- [ ] Log a day online and confirm the success sheet says it was backed up, then
  confirm the Records label disappears without reopening the app.
- [ ] Log a day offline and confirm the success sheet says it was not backed up,
  the Dashboard lists it, and Sync now clears it after reconnecting.
- [ ] Install a preview over the previous build and confirm every local day
  survives the update.
- [ ] Replace and remove a profile photo offline.
- [ ] Force-close while offline; confirm all local changes remain.
- [ ] Reconnect; confirm pending count reaches zero and a second device receives
  the changes.
- [ ] Leave the app closed and charged; confirm a background pass eventually
  uploads a pending day when the device allows background work.
- [ ] Make conflicting edits on two devices; confirm neither is overwritten and
  both “Keep this device” and “Use cloud version” work.
- [ ] Delete a placement with records offline; confirm tombstones remove it from
  the second device after reconnecting.
- [ ] Verify an expired Auth session reports the problem without deleting local
  records.

### Records and official output

- [ ] Confirm progress totals match integer-minute attendance totals.
- [ ] Export months with 28, 29, 30, and 31 days where test data is available.
- [ ] Compare the generated PDF visually with the official TMC OJT form.
- [ ] Confirm AM/PM values, totals, course/block, avatar behavior, and file saving.
- [ ] From Records → Print / Save OJT, time the first Create and subsequent
  Print preview on the same device. Edit a day offline, return to export, and
  confirm the updated PDF is saved as a new copy and leaves the first file intact.
- [ ] Confirm the official form's Period is just the exported month name and
  the daily totals use hours and minutes (for example, `8:30`).

### Account lifecycle

- [ ] Delete a test account only after its queued changes are synchronized.
- [ ] Confirm the Auth user, cloud profile, placements, records, and avatar object
  are gone.
- [ ] Confirm the device returns to sign-in and no deleted local data is shown.

## 4. Diagnostics and incident handling

- Open `interntrack://pilot-diagnostics` on the signed-in test device to run a
  sync check and share a privacy-safe report. It excludes identity, Auth UUIDs,
  photos, companies, notes, and attendance rows.
- Record the report, exact local time, device model, OS version, app build, and
  reproduction steps for every issue.
- The global render fallback prevents an unexpected render exception from
  becoming an unexplained blank screen and provides a session reference.
- CI must pass tests, TypeScript, Expo lint, and Expo Doctor before a preview or
  production build.
- For unattended or larger pilots, configure Sentry before distribution. Create
  the Sentry project first, run the official React Native wizard, keep
  `SENTRY_AUTH_TOKEN` as a sensitive EAS build variable, and verify source maps
  with a release build. Do not enable session replay until its privacy impact is
  reviewed.

## 5. Pilot release notes

### Preview build 17 — 10 December 2026

- App version `2.1.2`, native `versionCode 17`, source commit `30fd8ed`.
  Package remains `com.interntrack.app`; the signing key is unchanged, so this
  installs over build 16 without uninstalling.
- Hardens the activity calendar at large font and display sizes: day and
  weekday labels use fixed, unscaled sizes and no longer set `numberOfLines`,
  which removes the Android ellipsis path for two-digit dates.
- Both AM and PM fields now offer a clear action (`Clear AM session` /
  `Clear PM session`), so a morning-only or afternoon-only day can be logged
  without editing the stored values directly. The calculator, validation,
  progress totals, and printed TMC layout are unchanged.
- Settings → About now shows the native build number (`2.1.2 (17)`), so a
  tester can distinguish preview builds that share a version name.
- Checks at build time: TypeScript, Expo lint, and all 439 Jest tests passed.
- [EAS build](https://expo.dev/accounts/jeymzzz/projects/interntrack/builds/cc383dda-1218-4a7a-8e93-3ec556bc3f31)
  / [Android APK](https://expo.dev/artifacts/eas/ZynkkYoDASdOh6Hlz0dZpMfZVHBoGecjj9C4LatCMpU.apk).
- Artifact size `105,289,949` bytes. SHA-256
  `051b6f8be0beb4b4a2a0606c6742cd48983ad4a81f18557714bdf7e48106a547`.
  Package `com.interntrack.app`, version `2.1.2` (`17`), `minSdkVersion 24`,
  `targetSdkVersion 36`; certificate SHA-256
  `b4f41b2d65c73e847bf140a5cf32c5a0971b90e21b2c989f4d3030e47e68b500`,
  matching build 16 and allowing an in-place update.
- Published to testers through
  [MediaFire](https://www.mediafire.com/file/l3ml8tyaajyaxkj/Intern_Track.apk/file);
  the hosted file reports `105,289,949` bytes, matching the EAS artifact; its
  start, middle, and end ranges are byte-identical to that APK. The landing
  page and portfolio both link to this file.
- Installed over build 16 on an Android 15 emulator at font scale `2.0` with an
  `810×1440` display; the app launched normally. Signed-in calendar and
  half-day acceptance still need the tester's device.

### Startup hotfix — 7 December 2026

- App version `2.1.1`; EAS assigns the next Android version code.
- Confirmed on the Infinix Hot 50 Pro+ running Android 15: build 11
  crashes in `androidx.startup.InitializationProvider`, before React starts,
  with `NoSuchMethodException: androidx.work.impl.WorkDatabase_Impl.<init> []`.
  APK disassembly confirms the class has no constructor in that release.
- Configure `expo-build-properties` to keep the WorkManager Room implementation,
  including its reflected constructor, in optimized release builds. Keep
  background synchronization enabled; do not disable the initializer or edit
  generated native projects. No log database migration is needed.
- Package, signing credentials, and minimum Android SDK 24 remain unchanged.
- TypeScript, Expo lint, all 396 tests (22 suites), and Expo Doctor (20/20)
  pass. Regression tests execute the real Expo prebuild mod against an in-memory
  ProGuard file and check that the keep rule survives repeated application.
- Release gate: inspect the replacement APK for a public no-argument
  `WorkDatabase_Impl` constructor, verify its signature, and have the tester
  install it over build 11 and verify cold startup. Code tests and APK integrity
  checks alone do not establish that a release starts successfully.
- The separate "package appears to be invalid" attempts logged a v2 signature
  content-digest mismatch. Check that a download is complete and matches the
  published APK hash before opening it. A `.pending` download is not ready.

### Preview build 11 — 6 December 2026

- **Known broken startup; superseded by the startup hotfix above.**
- App version `2.1.0`, native `versionCode 11`, source commit `253f7a0`.
  Package remains `com.interntrack.app`.
- [Completed EAS build](https://expo.dev/accounts/jeymzzz/projects/interntrack/builds/c573ab21-e685-48c3-ab05-fa680b85fabe)
  / [Android APK](https://expo.dev/artifacts/eas/p_RSolhQ-XWJb7RZWOHSrbr_NRZAdwy1FOZl-KYpYiY.apk).
  Install over the previous app; do not uninstall to update.
- Includes the build 10 recovery fixes: cloud days are pulled even when an
  avatar download fails, a failed upload no longer skips the pull, the native
  `Blob` crash is gone, migration v9 removes the local start-time constraint,
  exact duplicate days are collapsed, and a `23505` lost-response retry becomes
  an acknowledged save instead of a permanent error.
- Adds periodic background synchronization through `expo-background-task`
  (Android WorkManager, about every 15 minutes when the OS allows it). Android
  force-stop cancels scheduled work; foreground retry and **Sync now** remain.
- Adds **Settings → Backup file**: a JSON copy of the visible profile,
  placements, and days, saved through Android's folder picker or the iOS share
  sheet. Restoring is additive and idempotent; it never deletes or overwrites a
  newer day.
- Settings distinguishes days that are not backed up from other pending
  changes, and explains that automatic sync is the primary path.
- Checks at build time: TypeScript, Expo lint, all Jest tests, and Expo Doctor
  (20/20).
- Final Jest run: 21 suites, 393 tests passed. Device acceptance checks above
  remain unverified; no APK was installed locally.
- Downloaded APK verified with Android build tools: package
  `com.interntrack.app`, version `2.1.0` (`11`), `minSdkVersion 24`,
  `targetSdkVersion 36`, valid APK v2 signature.
- Signing certificate matches the downloaded build 9 APK (SHA-256
  `b4f41b2d65c73e847bf140a5cf32c5a0971b90e21b2c989f4d3030e47e68b500`),
  allowing an in-place update without uninstalling.
- APK SHA-256:
  `c01af8ae150cd71788cd5e2a8ac1b547a3ccdf51409950bebe8f8ebb64c84ff3`.

### Preview build 7 — 6 December 2026

- App version `2.0.0`, native `versionCode 7`, package `com.interntrack.app`.
- Commit `b2d6f0f`, profile `preview`, distribution `internal`.
- Build page:
  https://expo.dev/accounts/jeymzzz/projects/interntrack/builds/6adf3363-86a3-463b-ad6b-ea0cebbdb354
- APK:
  https://expo.dev/artifacts/eas/luXFYJQstIkxg94KygHR2_kDv7DX8sDaxkSuYFRYZyU.apk
- Artifact size `106,799,817` bytes. EAS does not publish a SHA-256; the
  artifact server's ETag is `32bb36d694691040d9d2a4eff23229f5`.
- Included fixes: complete six-week activity calendar and day-detail sheet,
  truthful server-error vs. offline auth messages, designed success
  confirmations, and a minimum three-second cold-launch splash.
- Checks at build time: TypeScript, Expo lint, and all 367 Jest tests passed.
- Supabase SMTP credentials were corrected after the Gmail `535` rejection.
  Confirmation delivery to Gmail, Outlook, and a school-managed address, plus
  the real-device acceptance matrix below, still need to be recorded.
- The pilot uses a dedicated Gmail account with an app password for now. Move to
  a transactional provider and authenticate the sender domain before expanding
  beyond the supervised pilot.

## 6. Pilot exit criteria

- [ ] Custom SMTP and sender-domain authentication pass.
- [ ] EAS preview variables exist and contain only public client configuration.
- [ ] CI is green on the pilot commit.
- [ ] The full acceptance matrix passes on physical devices.
- [ ] Production migration history matches the repository.
- [ ] Remote database lint has no warnings.
- [ ] Production dependency audit has no vulnerabilities.
- [ ] Pilot diagnostics can be shared from the preview build.
- [ ] A named coordinator owns tester support, incident triage, and pilot shutdown.
