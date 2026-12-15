# Windows PowerShell includes the native Appx module on hosted Windows runners.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:SQUIRREL_TEST_RUNNER -ne 'github-hosted' -or
    $env:RUNNER_OS -ne 'Windows' -or $env:GITHUB_EVENT_NAME -ne 'push' -or
    $env:GITHUB_REF -ne 'refs/heads/main' -or $env:SQUIRREL_DISPOSABLE_MSIX -ne 'true') {
    throw 'Only run on a disposable GitHub-hosted Windows runner after merging to main.'
}
$sdk = Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\bin\*\x64\makeappx.exe' |
    Sort-Object FullName -Descending | Select-Object -First 1
if (!$sdk) { throw 'Windows SDK required' }
$signTool = Join-Path $sdk.DirectoryName 'signtool.exe'
$id = [guid]::NewGuid().ToString('N')
$name = "Squirrel.Test.$id"
$subject = "CN=Squirrel CI $id"
$work = Join-Path $env:RUNNER_TEMP $name
$source = Join-Path $work 'source'
$unpacked = Join-Path $work 'unpacked'
$archive = Join-Path $PSScriptRoot 'dist\Squirrel-win-x64-preview-unsigned.msix'
if (Get-AppxPackage -Name $name) { throw 'Unexpected previous installation' }
[void][IO.Directory]::CreateDirectory($work)
& $sdk.FullName unpack /p $archive /d $unpacked
if ($LASTEXITCODE) { throw 'Cannot unpack preview' }
# MakeAppx generates a fresh block map for the edited manifest.
[void][IO.Directory]::CreateDirectory($source)
foreach ($file in 'AppxManifest.xml','Assets','Squirrel.exe','Squirrel-Notices.txt') {
    Copy-Item -LiteralPath (Join-Path $unpacked $file) -Destination $source -Recurse
}
$manifestPath = Join-Path $source 'AppxManifest.xml'
[xml]$manifest = Get-Content -LiteralPath $manifestPath -Raw
$manifest.Package.Identity.Name = $name
$manifest.Package.Identity.Publisher = $subject
$hash = (Get-FileHash -LiteralPath "$source\Squirrel.exe").Hash
$noticeHash = (Get-FileHash -LiteralPath "$source\Squirrel-Notices.txt").Hash
$certificate = New-SelfSignedCertificate -Type Custom -Subject $subject -KeyUsage DigitalSignature `
    -KeyExportPolicy NonExportable -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddDays(1) `
    -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3','2.5.29.19={text}CA=false')
$thumb = $certificate.Thumbprint
try {
    # Trust only the public leaf on this ephemeral machine. No root or private key export.
    $public = Join-Path $work 'test.cer'
    Export-Certificate -Cert $certificate -FilePath $public | Out-Null
    Import-Certificate -FilePath $public -CertStoreLocation Cert:\LocalMachine\TrustedPeople | Out-Null
    $family = $null
    foreach ($version in '0.9.0.1','0.9.0.2') {
        $manifest.Package.Identity.Version = $version
        $manifest.Save($manifestPath)
        $package = Join-Path $work "$version.msix"
        & $sdk.FullName pack /d $source /p $package
        if ($LASTEXITCODE) { throw 'Test package build failed' }
        & $signTool sign /fd SHA256 /sha1 $thumb $package
        if ($LASTEXITCODE) { throw 'Signing failed' }
        Add-AppxPackage -Path $package
        $installed = @(Get-AppxPackage -Name $name)
        if ($installed.Count -ne 1 -or $installed[0].Publisher -ne $subject -or
            $installed[0].Version.ToString() -ne $version -or $installed[0].Status -ne 'Ok') {
            throw "Unexpected package registration for $version"
        }
        if ($family -and $installed[0].PackageFamilyName -ne $family) { throw 'Package family changed' }
        $family = $installed[0].PackageFamilyName
        $binary = Join-Path $installed[0].InstallLocation 'Squirrel.exe'
        if ((Get-FileHash -LiteralPath $binary).Hash -ne $hash) { throw 'Installed binary mismatch' }
        $notices = Join-Path $installed[0].InstallLocation 'Squirrel-Notices.txt'
        if ((Get-FileHash -LiteralPath $notices).Hash -ne $noticeHash) { throw 'Installed notices mismatch' }
        Write-Output "Verified installed package $version and executable digest"
    }
} finally {
    try {
        Get-AppxPackage -Name $name | Where-Object Publisher -eq $subject | Remove-AppxPackage
    } finally {
        $leaf = "Cert:\LocalMachine\TrustedPeople\$thumb"
        if (Test-Path -LiteralPath $leaf) { Remove-Item -LiteralPath $leaf }
        Remove-Item -LiteralPath "Cert:\CurrentUser\My\$thumb" -DeleteKey
    }
}
if (Get-AppxPackage -Name $name) { throw 'Test package still installed' }
Write-Output 'MSIX uninstall verified'
