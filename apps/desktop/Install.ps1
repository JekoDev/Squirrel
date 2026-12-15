param([string]$Destination = (Join-Path $env:LOCALAPPDATA 'Programs\LeafyPaw\Squirrel'))
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot 'Squirrel.exe'
$expected = '__SHA256__'
$target = Join-Path $Destination 'Squirrel.exe'
$backup = Join-Path $Destination 'Squirrel.previous.exe'
$stage = Join-Path $Destination ([guid]::NewGuid().ToString() + '.tmp')
$noticeStage = $stage + '.txt'
$notices = Join-Path $Destination 'Squirrel-Notices.txt'
$oldNotices = $stage + '.previous.txt'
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
    [IO.File]::Copy((Join-Path $PSScriptRoot 'Squirrel-Notices.txt'), $noticeStage)
    if ((Get-FileHash -LiteralPath $noticeStage -Algorithm SHA256).Hash -ne '__NOTICE_SHA256__') {
        throw 'Squirrel notices checksum mismatch.'
    }
    $hadNotices = [IO.File]::Exists($notices)
    if ($hadNotices) {
        [IO.File]::Replace($noticeStage, $notices, $oldNotices)
    } else {
        [IO.File]::Move($noticeStage, $notices)
    }
    try {
        if ([IO.File]::Exists($target)) {
            [IO.File]::Replace($stage, $target, $backup)
        } else {
            [IO.File]::Move($stage, $target)
        }
    } catch {
        if ($hadNotices) {
            [IO.File]::Replace($oldNotices, $notices, $noticeStage)
        } else {
            [IO.File]::Move($notices, $noticeStage)
        }
        throw
    }
    if ($hadNotices) {
        Move-Item -LiteralPath $oldNotices -Destination (Join-Path $Destination 'Squirrel-Notices.previous.txt') -Force
    }
} finally {
    if ([IO.File]::Exists($stage)) { Remove-Item -LiteralPath $stage }
    if ([IO.File]::Exists($noticeStage)) { Remove-Item -LiteralPath $noticeStage }
}
Write-Output "Installed $target"
