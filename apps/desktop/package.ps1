param([string]$Publisher = 'CN=LeafyPaw')
$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    $sdk = Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\bin\*\x64\makeappx.exe' |
        Sort-Object FullName -Descending | Select-Object -First 1
    if (!$sdk) { throw 'Windows SDK with MakeAppx required' }
    if (!(rustc -vV | Select-String '^host: x86_64-pc-windows-msvc$')) { throw 'Windows x64 MSVC required' }
    cargo build --locked --release --offline
    if ($LASTEXITCODE) { throw 'Build failed' }
    $target = (cargo metadata --offline --locked --no-deps --format-version 1 | ConvertFrom-Json).target_directory
    $exe = Join-Path $target 'release\squirrel-desktop.exe'
    $hash = (Get-FileHash $exe).Hash
    $work = Join-Path $target ("pack-" + [guid]::NewGuid())
    $out = Join-Path $PSScriptRoot 'dist'
    $zip = "$out\Squirrel-win-x64-preview.zip"
    $msix = "$out\Squirrel-win-x64-preview-unsigned.msix"
    foreach ($dir in @($out,"$work\portable","$work\app\Assets")) {
        [void][IO.Directory]::CreateDirectory($dir)
    }
    Copy-Item $exe "$work\portable\Squirrel.exe"
    Copy-Item README.md "$work\portable"
    (Get-Content Install.ps1 -Raw).Replace('__SHA256__',$hash) |
        Set-Content "$work\portable\Install.ps1" -Encoding ascii
    Compress-Archive "$work\portable\*" $zip -Force
    Expand-Archive $zip "$work\check"
    $dest = "$work\installed"
    & "$work\check\Install.ps1" -Destination $dest
    [IO.File]::AppendAllText("$dest\Squirrel.exe",'old')
    $old = (Get-FileHash "$dest\Squirrel.exe").Hash
    & "$work\check\Install.ps1" -Destination $dest
    if ((Get-FileHash "$dest\Squirrel.previous.exe").Hash -ne $old) { throw 'Backup mismatch' }
    [IO.File]::AppendAllText("$work\check\Squirrel.exe",'tamper')
    try {
        & "$work\check\Install.ps1" -Destination $dest
        throw 'Corrupt install accepted'
    } catch {
        if ($_.Exception.Message -ne 'Squirrel checksum mismatch.') { throw }
    }
    if ((Get-FileHash "$dest\Squirrel.exe").Hash -ne $hash) { throw 'Upgrade mismatch' }

    [xml]$manifest = Get-Content AppxManifest.xml -Raw
    $manifest.Package.Identity.Publisher = $Publisher
    $manifest.Save("$work\app\AppxManifest.xml")
    Copy-Item $exe "$work\app\Squirrel.exe"
    foreach ($asset in @{Small=64;Store=128;Tile=512}.GetEnumerator()) {
        Copy-Item "../web/public/squirrel-logo-hex-$($asset.Value).png" "$work\app\Assets\$($asset.Key).png"
    }
    & $sdk.FullName pack /d "$work\app" /p $msix /o
    if ($LASTEXITCODE) { throw 'MSIX pack failed' }
    & $sdk.FullName unpack /p $msix /d "$work\unpacked"
    if ($LASTEXITCODE) { throw 'MSIX unpack failed' }
    foreach ($file in Get-ChildItem "$work\app" -File -Recurse) {
        $copy = $file.FullName.Replace("$work\app\", "$work\unpacked\")
        if ((Get-FileHash $copy).Hash -ne (Get-FileHash $file.FullName).Hash) { throw "Mismatch $copy" }
    }
    Get-FileHash $msix,$zip | ForEach-Object { "$($_.Hash)  $(Split-Path $_.Path -Leaf)" } |
        Set-Content "$out\SHA256SUMS.txt" -Encoding ascii
    Get-Content "$out\SHA256SUMS.txt"
} finally {
    Pop-Location
}
