# Squirrel Desktop · Windows x64 preview

Requires the current Microsoft Edge WebView2 Runtime and a running Squirrel server.

## Install or update

1. Compare `Get-FileHash .\Squirrel-win-x64-preview.zip` with the SHA-256 from a trusted release channel. The bundled hash only detects accidental changes. These preview files are unsigned.
2. Extract into a fresh folder. Run `Squirrel.exe` there or close Squirrel and run `.\Install.ps1` from the extracted folder in PowerShell. The installer copies the client to `%LOCALAPPDATA%\Programs\LeafyPaw\Squirrel`. Launch Squirrel.exe there and pin it if desired.
3. Repeat with a verified newer ZIP for a manual update. The previous binary is saved as `Squirrel.previous.exe`. To roll back, close Squirrel, move the current executable aside and rename the backup to Squirrel.exe. This only changes the client. No automatic updates.
4. To uninstall, sign out on each server and close the client. Remove the installed binaries. Erasing the separate profile directory also erases local site data. Sync pending work first.

## Sessions

Enter your trusted HTTPS server origin without a path. Loopback HTTP is for local development. Server selection, zoom, maximization and remember preference are stored under `%LOCALAPPDATA%\LeafyPaw\Squirrel`. Sign in on the server page. The client disables password saving, autofill, popups and navigation to other origins.

Private browsing is the default. Remembering a login uses a persistent WebView2 profile separated by server origin. Only use this on your own Windows account. Server expiry still applies. Closing the workspace returns to server selection. **Sign out before switching servers or disabling persistence.** Switching to private mode leaves existing persistent cookies and site data on disk.

## Build and verify from source

Use Rust stable x64 MSVC, Visual Studio C++ build tools, Windows SDK and PowerShell 7. From apps/desktop run `cargo fetch --locked`, `cargo test --locked --release` and `.\package.ps1`. The latter runs offline and checks ZIP installation, replacement, backup, tamper rejection and MSIX unpacked contents under the Cargo target directory. Outputs are in dist. From the repository root with dependencies installed and web built, run `node --import tsx scripts/check-desktop.mjs` for the separate WebView2 session test against a disposable SQLite API.

The unsigned MSIX is for packaging checks only. For distribution, set a higher manifest version, build with `-Publisher` matching the release certificate subject, sign and timestamp with the release key, verify with SignTool, regenerate published hashes and test installation, upgrade and removal on a clean Windows machine.
