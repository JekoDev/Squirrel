param([Parameter(Mandatory)][string]$OutputPath)
$ErrorActionPreference = 'Stop'
$graph = cargo metadata --manifest-path "$PSScriptRoot\Cargo.toml" --locked --offline --format-version 1 --filter-platform x86_64-pc-windows-msvc
if ($LASTEXITCODE) { throw 'Cannot read desktop dependency graph' }
$packages = ($graph | ConvertFrom-Json).packages | Where-Object source | Sort-Object name,version
if (!$packages) { throw 'Empty desktop dependency graph' }

# Preserve attribution while printing identical texts only once.
$texts = [Collections.Generic.Dictionary[string,Collections.Generic.List[string]]]::new([StringComparer]::Ordinal)
function Add-DesktopNotice([string]$Component, [string]$Path) {
    $item = Get-Item -LiteralPath $Path
    if ($item.LinkType -or $item.PSIsContainer -or $item.Length -gt 2MB) { throw "Invalid notice for $Component" }
    $text = [IO.File]::ReadAllText($item.FullName, [Text.UTF8Encoding]::new($false,$true)).Replace("`r`n","`n").TrimEnd()
    if (!$text) { throw "Empty notice for $Component" }
    if (!$texts.ContainsKey($text)) { $texts.Add($text,[Collections.Generic.List[string]]::new()) }
    $texts[$text].Add("$Component - $($item.Name)")
}

Add-DesktopNotice 'Squirrel Desktop' "$PSScriptRoot\..\..\LICENSE"
$webview = @('webview2-com@0.39.1','webview2-com-macros@0.8.1','webview2-com-sys@0.39.1')
foreach ($package in $packages) {
    $component = "$($package.name)@$($package.version)"
    $dir = Split-Path -Parent $package.manifest_path
    if (!$package.license) { throw "Missing license declaration for $component" }
    $files = @(Get-ChildItem -LiteralPath $dir -File | Where-Object Name -Match '^(license|licence|notice|copyright|copying|unlicense)' | Sort-Object Name)
    if ($component -in $webview) {
        Add-DesktopNotice $component "$PSScriptRoot\notices\webview2-rs-LICENSE"
    } elseif (!$files.Count) {
        throw "Missing license text for $component"
    }
    foreach ($file in $files) { Add-DesktopNotice $component $file.FullName }
    if ($package.name -eq 'webview2-com-sys') {
        $loader = (Get-FileHash -LiteralPath "$dir\x64\WebView2LoaderStatic.lib").Hash
        if ($loader -ne '89C6B872783B8F6C3CEDBFF618ADB42082D455C615453AE10CFC753F1E8F25D8') {
            throw 'Recheck the Microsoft SDK version and loader notices'
        }
        foreach ($file in 'webview2-sdk-LICENSE.txt','webview2-sdk-NOTICE.txt') {
            Add-DesktopNotice 'Microsoft.Web.WebView2@1.0.3800.47' "$PSScriptRoot\notices\$file"
        }
    }
}
$lines = @(
    'Squirrel Desktop | Windows x64 | Licenses and notices'
    ''
    'Cargo packages for this target, including build dependencies'
    foreach ($package in $packages) { "$($package.name)@$($package.version)  $($package.license)" }
    foreach ($entry in $texts.GetEnumerator()) {
        ''
        '------------------------------------------------------------'
        $entry.Value
        ''
        $entry.Key
    }
)
[IO.File]::WriteAllText($OutputPath, ($lines -join "`n") + "`n", [Text.UTF8Encoding]::new($false))
Write-Output "Collected notices for $($packages.Count) Cargo packages and the WebView2 loader"
