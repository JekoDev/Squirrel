param([string]$Destination = (Join-Path $env:LOCALAPPDATA 'Programs\LeafyPaw\Squirrel'))
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot 'Squirrel.exe'
$expected = '__SHA256__'
$target = Join-Path $Destination 'Squirrel.exe'
$backup = Join-Path $Destination 'Squirrel.previous.exe'
$stage = Join-Path $Destination ([guid]::NewGuid().ToString() + '.tmp')
if (Test-Path -LiteralPath $target) {
    $info = (Get-Item -LiteralPath $target).VersionInfo
    if ($info.ProductName -ne 'Squirrel' -or $info.CompanyName -ne 'LeafyPaw') {
        throw 'Destination contains an unrelated executable.'
    }
}
[void][IO.Directory]::CreateDirectory($Destination)
try {
    [IO.File]::Copy($source, $stage)
    if ((Get-FileHash -LiteralPath $stage -Algorithm SHA256).Hash -ne $expected) {
        throw 'Squirrel checksum mismatch.'
    }
    if ([IO.File]::Exists($target)) {
        [IO.File]::Replace($stage, $target, $backup)
    } else {
        [IO.File]::Move($stage, $target)
    }
} finally {
    if ([IO.File]::Exists($stage)) { Remove-Item -LiteralPath $stage }
}
Write-Output "Installed $target"
