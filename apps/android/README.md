# Android client · private preview

Squirrel opens your existing installation in Android System WebView. Use Android 9 or later and a current WebView. The app needs an HTTPS origin such as `https://warehouse.example.com` with a trusted certificate. Serve the app and API at that origin. The APK contains no server or model.

Verify the server address before entering credentials. The app remembers the address. Tap the address bar to return to server selection. **Sync pending work and sign out first.** Confirming a server change clears the app’s website data including unsent work. Reopening the same server preserves local data. Remote sign-out requires the normal logout flow. If the installed WebView lacks browsing data deletion, update it before switching. Use a trusted device.

Camera access requires an in-app prompt and Android permission. The web client decodes frames locally with BarcodeDetector or ZXing. Manual entry remains available. Use a desktop browser for file imports, downloads and external sign-in flows during preview.

## Squirrel Scanner

Run `python apps/android/build.py --scanner` for `dist/Squirrel-Scanner-1.0.0-preview.apk`. This separate package has its own login and storage. It opens `/scanner/` on the selected server. Deploy the matching web build first. Scan a product and a location to see stock, then select a lot when needed. Confirm the counted quantity to submit it for review. Warehouse access and count permissions apply. Reconnect and resolve pending entries in Inventory before signing out.

Run `node --import tsx scripts/check-scanner.mjs` after building the web app with Playwright Core available and SQUIRREL_TEST_CHROME pointing to Chrome. This uses synthetic camera frames. Repeat the device checks below for both packages, including printed labels and installation side by side. For the scanner release use `--scanner --release`.

## Build locally

Install Python 3.10+, JDK 21, Android SDK Platform 37.0 and Build Tools 36.0.0. Set `ANDROID_HOME` to the SDK root and put the JDK tools on PATH. The build downloads AndroidX WebKit 1.14.0 from Google Maven or reads a local copy from `SQUIRREL_WEBKIT_AAR`. Both paths verify the pinned SHA-256 before extraction. R8 removes unused classes. The APK includes the Apache 2.0 license in `assets/licenses`. From the repository root run

```sh
python apps/android/build.py
```

The build runs the Java origin tests, checks the package and signature, then writes `apps/android/dist/Squirrel-1.0.0-preview.apk` and its SHA-256 file. Pass `--output-dir <directory>` for isolated builds. Every preview uses a disposable key. Sync and uninstall the previous preview before installing another. Uninstalling erases pending work. Preview and production have separate application IDs.

The [CI workflow](../../.github/workflows/ci.yml) builds both previews and checks their digests. The build inspects the signed APK for the expected package, SDK levels, v3 signature, alignment, launcher, start path and camera and Internet permissions. It checks that debugging, Android backup and cleartext traffic are disabled. The main app opens `/` and the scanner opens `/scanner/`. Use an HTTPS hostname or a full dotted decimal IPv4 address with a matching certificate.

Run `python apps/android/test/signing.py` to rehearse both release builds. The test rejects missing credentials and a mismatched fingerprint before checking the two valid packages against the certificate exported from a temporary keystore. It removes the temporary directory on exit. CI receives no production keys and publishes no APKs.

### Rehearse an Android update

Use a disposable, unlocked English API 37 emulator named `SquirrelSwitch` at `emulator-5584` (800 × 1600, 320 dpi, default keyboard and font, no prompts). The test sends taps and text to this emulator. Leave it in the foreground with no personal data. Build the web app first. You also need the Android build tools above, Node dependencies, OpenSSL, Git history including `9b85ef0` and an unused device port 39447.

Run `python apps/android/test/upgrade.py` from the repository root. Each pair uses a temporary key, isolated package name and local HTTPS fixture. Version 9999 uses the earlier activity with today's build tooling. Version 10000 uses the current activity. The test backgrounds each app for 30 seconds before upgrading, checks server selection and session continuity, then signs out. The scanner must deliver one previously queued count exactly once. Set `SQUIRREL_SCANNER_ONLY=1` to repeat just the scanner run. Only the test packages are uninstalled. Repeat with final signed builds on physical devices before release.

For an immediate update, set `SQUIRREL_IMMEDIATE_UPGRADE=1`. Both versions (10000 and 10001) then use the current activity. The test requires the install request within two seconds of sending HOME. This measures the start of installation after backgrounding, not the time since login or completion of installation.

Both modes stop the upgraded client, expire its server session in the temporary SQLite database, then reopen the app. The test checks that the server receives a session cookie, rejects it with HTTP 401, and that the user can sign in again and sign out. No cookie values are logged.

### Check camera consent and release

Use the same disposable emulator and web build as above. Start the emulator with `-camera-back emulated -camera-front none` and set `ANDROID_AVD_HOME` to the directory containing `SquirrelSwitch.avd`. Set `SQUIRREL_CAMERA_TEST=1` for `python apps/android/test/upgrade.py`. This mode installs only the current test build. It checks the virtual camera configuration before running. Leave `SQUIRREL_SCANNER_ONLY` unset to cover both apps.

The test opens the camera from Inventory in the main app and from the product field in Scanner. It declines the app prompt, declines Android permission, grants access and checks the active camera client through Android's camera service. Closing the scanner or going Home must release the camera. Backgrounding a pending app prompt must cancel it. A new scan needs explicit consent even with Android permission. The test does not submit a count. Printed labels, focus, lighting and hardware-specific behavior still require a physical device.

## Release gate R25

The 2026-12-15 preview check used a clean Android 17 emulator (API 37, WebView 145.0.7632.218). Both APKs installed separately. A temporary HTTPS server presented a self-signed certificate for its loopback address. Both WebViews refused the handshake and returned to server selection with an error message. The main app showed English and the scanner showed German. The scanner remembered its address after reopening. The test service received no HTTP request. This check covers the error path only.

| Tested preview | SHA-256 |
| --- | --- |
| Squirrel | `0385570618466eb7291dafa18a4dc6ff4e883d6bc7a5402bb7576c44df91a158` |
| Scanner | `7fc52ba47c1fdfa88b73abae40c4a353b6e64b8c34ec8eb343c2a42cb8942925` |

Use a protected runner with the long-lived release keystore outside this checkout. Inject `SQUIRREL_ANDROID_KEYSTORE`, `SQUIRREL_ANDROID_ALIAS`, `SQUIRREL_ANDROID_STORE_PASSWORD`, `SQUIRREL_ANDROID_KEY_PASSWORD` and an independently recorded `SQUIRREL_ANDROID_CERT_SHA256` through the secret store. Run `python apps/android/build.py --release`. A missing value or unexpected signer fails the build. Only distribute artifacts from a successful clean build. Publish the verified fingerprint and checksum beside the APK.

Before release, test the signed build on Android devices against a test tenant. Record OS, WebView version, build digest and results for installation, upgrade with the same signer and a higher version code, rejected invalid certificates, origin changes, DE/EN login, camera approval and denial, manual entry, offline queue and reconnect, expiry, logout and return via Back. Check persistent data after restart. R21 covers the separate scanner.
