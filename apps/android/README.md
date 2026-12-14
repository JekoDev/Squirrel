# Android client · private preview

Squirrel opens your existing installation in Android System WebView. Use Android 9 or later and a current WebView. The app needs an HTTPS origin such as `https://warehouse.example.com` with a trusted certificate. Serve the app and API at that origin. The APK contains no server or model.

Verify the server address before entering credentials. The app remembers the address. WebView stores ordinary site data and cookies. Tap the address bar to return to server selection. Sync pending work and sign out before switching servers or removing the app. Switching clears cookies but leaves origin-specific local storage on the device. Remote sign-out requires the normal logout flow. Use a trusted device.

Camera access requires an in-app prompt and Android permission. The web client decodes frames locally with BarcodeDetector or ZXing. Manual entry remains available. Use a desktop browser for file imports, downloads and external sign-in flows during preview.

## Squirrel Scanner

Run `python apps/android/build.py --scanner` for `dist/Squirrel-Scanner-1.0.0-preview.apk`. This separate package has its own login and storage. It opens `/scanner/` on the selected server. Deploy the matching web build first. Scan a product and a location to see stock, then select a lot when needed. Confirm the counted quantity to submit it for review. Warehouse access and count permissions apply. Reconnect and resolve pending entries in Inventory before signing out.

Run `node --import tsx scripts/check-scanner.mjs` after building the web app with Playwright Core available and SQUIRREL_TEST_CHROME pointing to Chrome. This uses synthetic camera frames. Repeat the device checks below for both packages, including printed labels and installation side by side. For the scanner release use `--scanner --release`.

## Build locally

Install Python 3.10+, JDK 21, Android SDK Platform 37.0 and Build Tools 36.0.0. Set `ANDROID_HOME` to the SDK root and put the JDK tools on PATH. From the repository root run

```sh
python apps/android/build.py
```

The build runs the Java origin tests, checks the package and signature, then writes `apps/android/dist/Squirrel-1.0.0-preview.apk` and its SHA-256 file. Every preview uses a disposable key. Sync and uninstall the previous preview before installing another. Uninstalling erases pending work. Preview and production have separate application IDs.

## Release gate R25

Use a protected runner with the long-lived release keystore outside this checkout. Inject `SQUIRREL_ANDROID_KEYSTORE`, `SQUIRREL_ANDROID_ALIAS`, `SQUIRREL_ANDROID_STORE_PASSWORD`, `SQUIRREL_ANDROID_KEY_PASSWORD` and an independently recorded `SQUIRREL_ANDROID_CERT_SHA256` through the secret store. Run `python apps/android/build.py --release`. A missing value or unexpected signer fails the build. Only distribute artifacts from a successful clean build. Publish the verified fingerprint and checksum beside the APK.

Before release, test the signed build on Android devices against a test tenant. Record OS, WebView version, build digest and results for installation, upgrade with the same signer and a higher version code, rejected invalid certificates, origin changes, DE/EN login, camera approval and denial, manual entry, offline queue and reconnect, expiry, logout and return via Back. Check persistent data after restart. R21 covers the separate scanner.
