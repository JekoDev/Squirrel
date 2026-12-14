Add-Type -AssemblyName System.Drawing

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$publicRoot = Join-Path $repoRoot 'apps\web\public'
$circleLogo = [System.Drawing.Bitmap]::FromFile((Join-Path $publicRoot 'squirrel-logo-circle.png'))
$hexLogo = [System.Drawing.Bitmap]::FromFile((Join-Path $publicRoot 'squirrel-logo-hex.png'))

function C([string]$Hex, [int]$Alpha = 255) {
  $base = [System.Drawing.ColorTranslator]::FromHtml($Hex)
  [System.Drawing.Color]::FromArgb($Alpha, $base.R, $base.G, $base.B)
}

function Text($G, [string]$Value, [float]$X, [float]$Y, [float]$Size, [string]$Color = '#1d2926', [bool]$Bold = $false) {
  $style = if ($Bold) { [System.Drawing.FontStyle]::Bold } else { [System.Drawing.FontStyle]::Regular }
  $font = [System.Drawing.Font]::new('Segoe UI', $Size, $style, [System.Drawing.GraphicsUnit]::Pixel)
  $brush = [System.Drawing.SolidBrush]::new((C $Color))
  $G.DrawString($Value, $font, $brush, $X, $Y)
  $brush.Dispose()
  $font.Dispose()
}

function Fill($G, [float]$X, [float]$Y, [float]$W, [float]$H, [string]$Color, [int]$Alpha = 255) {
  $brush = [System.Drawing.SolidBrush]::new((C $Color $Alpha))
  $G.FillRectangle($brush, $X, $Y, $W, $H)
  $brush.Dispose()
}

function RoundRect($G, [float]$X, [float]$Y, [float]$W, [float]$H, [float]$Radius, [string]$Color, [int]$Alpha = 255, [string]$Border = '', [float]$BorderWidth = 1) {
  $path = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $d = $Radius * 2
  $path.AddArc($X, $Y, $d, $d, 180, 90)
  $path.AddArc($X + $W - $d, $Y, $d, $d, 270, 90)
  $path.AddArc($X + $W - $d, $Y + $H - $d, $d, $d, 0, 90)
  $path.AddArc($X, $Y + $H - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  $brush = [System.Drawing.SolidBrush]::new((C $Color $Alpha))
  $G.FillPath($brush, $path)
  $brush.Dispose()
  if ($Border) {
    $pen = [System.Drawing.Pen]::new((C $Border), $BorderWidth)
    $G.DrawPath($pen, $path)
    $pen.Dispose()
  }
  $path.Dispose()
}

function Line($G, [float]$X1, [float]$Y1, [float]$X2, [float]$Y2, [string]$Color = '#8b9690', [float]$Width = 1, [int]$Alpha = 255) {
  $pen = [System.Drawing.Pen]::new((C $Color $Alpha), $Width)
  $G.DrawLine($pen, $X1, $Y1, $X2, $Y2)
  $pen.Dispose()
}

function Dot($G, [float]$X, [float]$Y, [float]$Size, [string]$Color, [int]$Alpha = 255) {
  $brush = [System.Drawing.SolidBrush]::new((C $Color $Alpha))
  $G.FillEllipse($brush, $X, $Y, $Size, $Size)
  $brush.Dispose()
}

function Glow($G, [float]$X, [float]$Y, [float]$W, [float]$H, [string]$Color, [int]$Alpha) {
  $path = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $path.AddEllipse($X, $Y, $W, $H)
  $brush = [System.Drawing.Drawing2D.PathGradientBrush]::new($path)
  $brush.CenterColor = C $Color $Alpha
  $brush.SurroundColors = @((C $Color 0))
  $G.FillPath($brush, $path)
  $brush.Dispose()
  $path.Dispose()
}

function Logo($G, $Image, [float]$X, [float]$Y, [float]$Size, [string]$Kind = 'circle') {
  if ($Kind -eq 'hex') { $source = [System.Drawing.Rectangle]::new(512, 256, 512, 512) }
  else { $source = [System.Drawing.Rectangle]::new(384, 128, 768, 768) }
  $target = [System.Drawing.Rectangle]::new([int]$X, [int]$Y, [int]$Size, [int]$Size)
  $G.DrawImage($Image, $target, $source, [System.Drawing.GraphicsUnit]::Pixel)
}

function Icon($G, [string]$Name, [float]$X, [float]$Y, [string]$Color, [float]$Size = 18) {
  $s = $Size / 24
  $x = $X; $y = $Y
  switch ($Name) {
    'overview' {
      RoundRect $G ($x + 2*$s) ($y + 2*$s) (8*$s) (8*$s) (1.5*$s) $Color 0 $Color 1.4
      RoundRect $G ($x + 14*$s) ($y + 2*$s) (8*$s) (6*$s) (1.5*$s) $Color 0 $Color 1.4
      RoundRect $G ($x + 14*$s) ($y + 12*$s) (8*$s) (10*$s) (1.5*$s) $Color 0 $Color 1.4
      RoundRect $G ($x + 2*$s) ($y + 15*$s) (8*$s) (7*$s) (1.5*$s) $Color 0 $Color 1.4
    }
    'box' {
      Line $G ($x+3*$s) ($y+7*$s) ($x+12*$s) ($y+3*$s) $Color 1.4
      Line $G ($x+12*$s) ($y+3*$s) ($x+21*$s) ($y+7*$s) $Color 1.4
      Line $G ($x+3*$s) ($y+7*$s) ($x+12*$s) ($y+12*$s) $Color 1.4
      Line $G ($x+21*$s) ($y+7*$s) ($x+12*$s) ($y+12*$s) $Color 1.4
      Line $G ($x+3*$s) ($y+7*$s) ($x+3*$s) ($y+17*$s) $Color 1.4
      Line $G ($x+21*$s) ($y+7*$s) ($x+21*$s) ($y+17*$s) $Color 1.4
      Line $G ($x+3*$s) ($y+17*$s) ($x+12*$s) ($y+22*$s) $Color 1.4
      Line $G ($x+21*$s) ($y+17*$s) ($x+12*$s) ($y+22*$s) $Color 1.4
      Line $G ($x+12*$s) ($y+12*$s) ($x+12*$s) ($y+22*$s) $Color 1.4
    }
    'brain' {
      RoundRect $G ($x+3*$s) ($y+3*$s) (18*$s) (15*$s) (4*$s) $Color 0 $Color 1.4
      Line $G ($x+7*$s) ($y+9*$s) ($x+17*$s) ($y+9*$s) $Color 1.3
      Line $G ($x+7*$s) ($y+13*$s) ($x+14*$s) ($y+13*$s) $Color 1.3
      Line $G ($x+9*$s) ($y+18*$s) ($x+5*$s) ($y+22*$s) $Color 1.3
    }
    'receive' {
      Line $G ($x+12*$s) ($y+2*$s) ($x+12*$s) ($y+16*$s) $Color 1.5
      Line $G ($x+7*$s) ($y+11*$s) ($x+12*$s) ($y+16*$s) $Color 1.5
      Line $G ($x+17*$s) ($y+11*$s) ($x+12*$s) ($y+16*$s) $Color 1.5
      Line $G ($x+4*$s) ($y+18*$s) ($x+4*$s) ($y+22*$s) $Color 1.5
      Line $G ($x+4*$s) ($y+22*$s) ($x+20*$s) ($y+22*$s) $Color 1.5
    }
    'orders' {
      RoundRect $G ($x+4*$s) ($y+2*$s) (16*$s) (20*$s) (2*$s) $Color 0 $Color 1.4
      Line $G ($x+8*$s) ($y+9*$s) ($x+16*$s) ($y+9*$s) $Color 1.3
      Line $G ($x+8*$s) ($y+13*$s) ($x+16*$s) ($y+13*$s) $Color 1.3
      Line $G ($x+8*$s) ($y+17*$s) ($x+14*$s) ($y+17*$s) $Color 1.3
    }
    'transfer' {
      Line $G ($x+3*$s) ($y+7*$s) ($x+20*$s) ($y+7*$s) $Color 1.4
      Line $G ($x+16*$s) ($y+3*$s) ($x+20*$s) ($y+7*$s) $Color 1.4
      Line $G ($x+16*$s) ($y+11*$s) ($x+20*$s) ($y+7*$s) $Color 1.4
      Line $G ($x+21*$s) ($y+17*$s) ($x+4*$s) ($y+17*$s) $Color 1.4
      Line $G ($x+8*$s) ($y+13*$s) ($x+4*$s) ($y+17*$s) $Color 1.4
      Line $G ($x+8*$s) ($y+21*$s) ($x+4*$s) ($y+17*$s) $Color 1.4
    }
    'chart' {
      Line $G ($x+3*$s) ($y+21*$s) ($x+3*$s) ($y+3*$s) $Color 1.4
      Line $G ($x+3*$s) ($y+21*$s) ($x+22*$s) ($y+21*$s) $Color 1.4
      Line $G ($x+6*$s) ($y+17*$s) ($x+11*$s) ($y+11*$s) $Color 1.7
      Line $G ($x+11*$s) ($y+11*$s) ($x+15*$s) ($y+14*$s) $Color 1.7
      Line $G ($x+15*$s) ($y+14*$s) ($x+21*$s) ($y+6*$s) $Color 1.7
    }
    'users' {
      $pen = [System.Drawing.Pen]::new((C $Color), 1.4)
      $G.DrawEllipse($pen, $x+5*$s, $y+2*$s, 7*$s, 7*$s)
      $G.DrawEllipse($pen, $x+14*$s, $y+4*$s, 6*$s, 6*$s)
      $G.DrawArc($pen, $x+2*$s, $y+11*$s, 14*$s, 11*$s, 180, 180)
      $G.DrawArc($pen, $x+13*$s, $y+13*$s, 10*$s, 9*$s, 180, 180)
      $pen.Dispose()
    }
  }
}

function Sidebar($G, [int]$Height) {
  $rect = [System.Drawing.Rectangle]::new(0, 0, 248, $Height)
  $gradient = [System.Drawing.Drawing2D.LinearGradientBrush]::new($rect, (C '#03150d'), (C '#164a35'), [System.Drawing.Drawing2D.LinearGradientMode]::Vertical)
  $G.FillRectangle($gradient, $rect)
  $gradient.Dispose()
  Glow $G -42 105 170 150 '#207095' 62
  Glow $G 52 126 200 130 '#14b97e' 72
  Glow $G 142 154 160 110 '#1b7761' 60
  foreach ($particle in @(@(24,46),@(171,71),@(212,229),@(65,286),@(195,424),@(32,612),@(174,744),@(82,919))) { Dot $G $particle[0] $particle[1] 2 '#a8f3cb' 180 }
  Logo $G $circleLogo 16 16 49 'circle'
  Text $G 'leafypaw' 75 20 17 '#f4f8f4' $true
  Text $G 'S Q U I R R E L' 76 43 8 '#b6d2c2' $true
  Text $G 'ARBEITSBEREICH' 29 91 9 '#91b1a0' $true
  $items = @(
    @{Y=107; Name='overview'; Label='Übersicht'; Active=$true; Count=''},
    @{Y=154; Name='box'; Label='Bestand'; Active=$false; Count=''},
    @{Y=201; Name='brain'; Label='Squirrel Brain'; Active=$false; Count=''}
  )
  foreach ($item in $items) { DrawNav $G $item }
  Text $G 'VORGÄNGE' 29 274 9 '#91b1a0' $true
  $items = @(
    @{Y=290; Name='receive'; Label='Wareneingang'; Active=$false; Count=''},
    @{Y=337; Name='orders'; Label='Bestellungen'; Active=$false; Count='4'},
    @{Y=384; Name='transfer'; Label='Umlagerungen'; Active=$false; Count=''},
    @{Y=431; Name='chart'; Label='Berichte'; Active=$false; Count=''},
    @{Y=478; Name='users'; Label='Nutzer'; Active=$false; Count=''}
  )
  foreach ($item in $items) { DrawNav $G $item }
  RoundRect $G 19 ($Height-126) 210 52 9 '#ffffff' 11 '#d3efc5' 1
  Dot $G 30 ($Height-107) 8 '#a4df83' 255
  Text $G 'WH-MAIN' 47 ($Height-115) 10 '#f3f8f3' $true
  Text $G 'Berlin DC' 47 ($Height-99) 9 '#a5c1b2'
  Line $G 20 ($Height-60) 228 ($Height-60) '#d3efc5' 1 36
  Dot $G 22 ($Height-44) 32 '#ecd8bd'
  Text $G 'TH' 29 ($Height-39) 10 '#6f4831' $true
  Text $G 'Tris Herp' 64 ($Height-46) 10 '#f3f8f3' $true
  Text $G 'Administrator' 64 ($Height-30) 8 '#a6c1b2'
  RoundRect $G 162 ($Height-46) 70 25 6 '#ffffff' 0 '#d3efc5' 1
  Text $G 'Abmelden' 170 ($Height-41) 8 '#c1d3c9'
}

function DrawNav($G, $Item) {
  $color = if ($Item.Active) { '#ffffff' } else { '#b5cbbd' }
  if ($Item.Active) {
    RoundRect $G 15 $Item.Y 218 42 9 '#225541' 255
    RoundRect $G 15 ($Item.Y+9) 3 24 1.5 '#91d577' 255
  }
  Icon $G $Item.Name 27 ($Item.Y+12) $color 18
  Text $G $Item.Label 59 ($Item.Y+13) 11 $color $Item.Active
  if ($Item.Count) {
    RoundRect $G 204 ($Item.Y+11) 21 20 6 '#ffffff' 14
    Text $G $Item.Count 211 ($Item.Y+14) 9 '#d0e7d8' $true
  }
}

function Canvas([int]$Width, [int]$Height, [string]$Background) {
  $bitmap = [System.Drawing.Bitmap]::new($Width, $Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $graphics.Clear((C $Background))
  return @{Bitmap=$bitmap; Graphics=$graphics}
}

function Metric($G, [float]$X, [float]$Y, [float]$W, [string]$Title, [string]$Value, [string]$Detail, [string]$Tone, [string]$IconName) {
  RoundRect $G $X $Y $W 134 10 '#ffffff' 255 '#e9ede8' 1
  $toneBg = switch ($Tone) { 'green' {'#ebf5ee'} 'blue' {'#edf4fb'} 'amber' {'#fbf3e5'} default {'#f2effa'} }
  $tone = switch ($Tone) { 'green' {'#3d8a61'} 'blue' {'#4d80b9'} 'amber' {'#ba8a3c'} default {'#8171ae'} }
  RoundRect $G ($X+16) ($Y+15) 31 31 8 $toneBg
  Icon $G $IconName ($X+22) ($Y+21) $tone 19
  Text $G '···' ($X+$W-30) ($Y+14) 16 '#b0b9b2'
  Text $G $Title ($X+16) ($Y+56) 10 '#78857d'
  Text $G $Value ($X+16) ($Y+74) 25 '#23322a' $true
  Text $G $Detail ($X+16) ($Y+108) 9 '#939d96'
}

function DashboardTopbar($G, [int]$Width, [bool]$Mobile = $false) {
  $height = if ($Mobile) { 58 } else { 72 }
  if ($Mobile) {
    Fill $G 0 0 $Width $height '#ffffff'
    Line $G 0 ($height-1) $Width ($height-1) '#e8ece6' 1
    Logo $G $hexLogo 14 14 29 'hex'
    Text $G 'Übersicht' 52 22 11 '#2b3833' $true
    RoundRect $G ($Width-119) 13 30 31 8 '#fbfcfa' 255 '#e8ece6' 1
    Icon $G 'overview' ($Width-113) 20 '#75827b' 17
    Dot $G ($Width-77) 24 7 '#63b782' 255
    RoundRect $G ($Width-58) 17 42 24 7 '#ffffff' 255 '#e6ebe5' 1
    Text $G 'DE' ($Width-46) 22 9 '#516158' $true
  } else {
    Fill $G 248 0 ($Width-248) $height '#ffffff'
    Line $G 248 ($height-1) $Width ($height-1) '#e8ece6' 1
    Text $G 'Lager' 287 29 11 '#849089'
    Text $G '/' 323 29 11 '#c4ccc6'
    Text $G 'Übersicht' 339 29 11 '#2b3833' $true
    RoundRect $G ($Width-570) 18 245 35 8 '#fbfcfa' 255 '#e8ece6' 1
    Icon $G 'overview' ($Width-561) 27 '#99a39d' 16
    Text $G 'Suche' ($Width-534) 28 10 '#a5aea8'
    Dot $G ($Width-285) 32 7 '#63b782' 255
    Text $G 'Verbunden' ($Width-271) 27 10 '#64736a'
    RoundRect $G ($Width-188) 22 39 25 7 '#ffffff' 255 '#e6ebe5' 1
    Text $G 'DE' ($Width-177) 28 9 '#516158' $true
  }
}

function DesktopDashboard([string]$OutPath) {
  $canvas = Canvas 1600 1000 '#f5f6f2'; $g = $canvas.Graphics
  Sidebar $g 1000
  Fill $g 248 0 1352 1000 '#f5f6f2'
  DashboardTopbar $g 1600
  Text $g 'LAGER · BERLIN' 287 101 9 '#8d9b91' $true
  Text $g 'Übersicht' 287 121 25 '#202c27' $true
  Text $g 'Alles Wichtige zu Bestand, Aufträgen und Lagerbewegungen.' 287 153 11 '#839087'
  RoundRect $g 1410 117 151 36 7 '#267c56'
  Text $g '+  Artikel hinzufügen' 1423 128 10 '#ffffff' $true
  $xs = @(287, 608, 929, 1250)
  Metric $g $xs[0] 185 307 'Artikel im Bestand' '1.284' '↗  4,8%   zum Vormonat' 'green' 'box'
  Metric $g $xs[1] 185 307 'Kunden' '216' '↗  12   neue Kunden' 'blue' 'users'
  Metric $g $xs[2] 185 307 'Offene Bestellungen' '28' '7 heute   warten auf Bearbeitung' 'amber' 'orders'
  Metric $g $xs[3] 185 307 'Nachbestellen' '12' 'Bestand unter Mindestmenge' 'violet' 'chart'
  RoundRect $g 287 337 821 238 10 '#ffffff' 255 '#e8ece7' 1
  Text $g 'Bestandsentwicklung' 307 353 13 '#293730' $true
  Text $g 'Verfügbare und reservierte Mengen · letzte 7 Tage' 307 374 9 '#98a199'
  Text $g '●  Verfügbar' 307 397 9 '#617168'
  Dot $g 307 400 7 '#3d9665'
  Text $g '●  Reserviert' 391 397 9 '#617168'
  Dot $g 391 400 7 '#b9d8bd'
  for ($i=0; $i -lt 4; $i++) { Line $g 307 (431 + $i*31) 1087 (431 + $i*31) '#eef1ed' 1 }
  $heights = @(45,62,54,76,71,91,83,104,96,116,108,130)
  for ($i=0; $i -lt $heights.Count; $i++) {
    $x = 319 + $i*62
    $gradientRect = [System.Drawing.Rectangle]::new($x, 548-$heights[$i], 31, $heights[$i])
    $bar = [System.Drawing.Drawing2D.LinearGradientBrush]::new($gradientRect, (C '#73bf8c'), (C '#2c8058'), [System.Drawing.Drawing2D.LinearGradientMode]::Vertical)
    RoundRect $g $x (548-$heights[$i]) 31 $heights[$i] 4 '#3d9665' 230
    $bar.Dispose()
  }
  Text $g 'Mo' 318 554 8 '#98a199'; Text $g 'Di' 442 554 8 '#98a199'; Text $g 'Mi' 566 554 8 '#98a199'; Text $g 'Do' 690 554 8 '#98a199'; Text $g 'Fr' 814 554 8 '#98a199'; Text $g 'Sa' 938 554 8 '#98a199'; Text $g 'So' 1062 554 8 '#98a199'
  RoundRect $g 1123 337 438 238 10 '#ffffff' 255 '#e8ece7' 1
  Text $g 'Letzte Bewegungen' 1143 353 13 '#293730' $true
  Text $g 'Aktuelle Lageraktivität' 1143 374 9 '#98a199'
  Text $g 'Alle ansehen  →' 1470 355 9 '#37815c' $true
  $rows = @(
    @('Bio-Haferdrink 1L','WE-1048 · vor 8 Min.','+240 Stk.'),
    @('Jute Einkaufstasche','AU-2073 · vor 22 Min.','−18 Stk.'),
    @('Olivenöl nativ 500ml','UM-0312 · vor 47 Min.','+36 Stk.'),
    @('Recycling Notizbuch A5','AU-2071 · vor 1 Std.','−12 Stk.')
  )
  for ($i=0; $i -lt $rows.Count; $i++) {
    $y = 396 + $i*42
    Line $g 1143 $y 1541 $y '#f0f2ef' 1
    Text $g $rows[$i][0] 1143 ($y+7) 10 '#34443a' $true
    Text $g $rows[$i][1] 1143 ($y+23) 8 '#98a199'
    Dot $g 1474 ($y+15) 6 '#63b782'
    Text $g $rows[$i][2] 1487 ($y+11) 9 '#617168'
  }
  RoundRect $g 287 592 1274 260 10 '#ffffff' 255 '#e8ece7' 1
  Text $g 'Nachbestellvorschläge' 307 608 13 '#293730' $true
  Text $g 'Verfügbarer, bestellter und eingehender Bestand ist berücksichtigt.' 307 630 9 '#98a199'
  Text $g 'Vorschläge öffnen  →' 1444 610 9 '#37815c' $true
  Fill $g 287 652 1274 31 '#fafcf9'
  Text $g 'ARTIKEL' 307 662 8 '#919c94' $true
  Text $g 'LAGERPLATZ' 715 662 8 '#919c94' $true
  Text $g 'VERFÜGBAR' 907 662 8 '#919c94' $true
  Text $g 'MELDEBESTAND' 1080 662 8 '#919c94' $true
  Text $g 'VORSCHLAG' 1326 662 8 '#919c94' $true
  $tableRows = @(
    @('Bio-Haferdrink 1L','SKU-10482 · Getränk','A-01-03','18 Stk.','30 Stk.','24 Stk.'),
    @('Olivenöl nativ 500ml','SKU-20817 · Lebensmittel','B-03-01','9 Stk.','20 Stk.','24 Stk.'),
    @('Recycling Notizbuch A5','SKU-44102 · Büro','C-02-04','6 Stk.','15 Stk.','18 Stk.')
  )
  for ($i=0; $i -lt $tableRows.Count; $i++) {
    $y = 683 + $i*48
    Line $g 287 ($y+46) 1561 ($y+46) '#f0f2ef' 1
    Dot $g 307 ($y+8) 29 '#edf4e9'
    Text $g '◇' 314 ($y+12) 14 '#5c8457' $true
    Text $g $tableRows[$i][0] 348 ($y+5) 10 '#38463e' $true
    Text $g $tableRows[$i][1] 348 ($y+22) 8 '#9ca69e'
    Text $g $tableRows[$i][2] 715 ($y+14) 9 '#617168'
    Text $g $tableRows[$i][3] 907 ($y+14) 9 '#58665d'
    Text $g $tableRows[$i][4] 1080 ($y+14) 9 '#58665d'
    RoundRect $g 1326 ($y+10) 59 24 6 '#fbf3e5'
    Text $g $tableRows[$i][5] 1336 ($y+16) 8 '#956e32' $true
  }
  Line $g 287 884 1561 884 '#e6ebe5' 1
  Text $g 'LeafyPaw · Squirrel · lokale Vorschau mit Beispieldaten' 287 897 8 '#a0aaa2'
  Text $g '3 Lagerbereiche · Heute, 10. Dez. 2026' 1368 897 8 '#a0aaa2'
  $canvas.Bitmap.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $canvas.Bitmap.Dispose()
}

function MobileDashboard([string]$OutPath) {
  $canvas = Canvas 390 844 '#f5f6f2'; $g = $canvas.Graphics
  DashboardTopbar $g 390 $true
  Text $g 'LAGER · BERLIN' 14 76 8 '#8d9b91' $true
  Text $g 'Übersicht' 14 91 22 '#202c27' $true
  Text $g 'Bestand und Lageraktivität auf einen Blick.' 14 119 9 '#839087'
  RoundRect $g 285 91 91 31 7 '#267c56'
  Text $g '+ Artikel' 297 100 9 '#ffffff' $true
  Metric $g 14 149 176 'Artikel im Bestand' '1.284' '↗ 4,8% zum Vormonat' 'green' 'box'
  Metric $g 200 149 176 'Kunden' '216' '↗ 12 neu' 'blue' 'users'
  Metric $g 14 292 176 'Offene Bestellungen' '28' '7 heute' 'amber' 'orders'
  Metric $g 200 292 176 'Nachbestellen' '12' 'Bestand prüfen' 'violet' 'chart'
  RoundRect $g 14 436 362 207 10 '#ffffff' 255 '#e8ece7' 1
  Text $g 'Bestandsentwicklung' 28 450 12 '#293730' $true
  Text $g 'Verfügbar · letzte 7 Tage' 28 469 8 '#98a199'
  for ($i=0; $i -lt 3; $i++) { Line $g 28 (497+$i*36) 362 (497+$i*36) '#eef1ed' 1 }
  $heights = @(45,62,54,76,71,91,83,104,96,116,108,130)
  for ($i=0; $i -lt 12; $i++) {
    $height = $heights[$i] * .72
    $x = 31 + $i*26
    RoundRect $g $x (614-$height) 13 $height 3 '#4f9d6d'
  }
  Text $g 'Mo' 29 617 7 '#98a199'; Text $g 'Di' 80 617 7 '#98a199'; Text $g 'Mi' 132 617 7 '#98a199'; Text $g 'Do' 184 617 7 '#98a199'; Text $g 'Fr' 236 617 7 '#98a199'; Text $g 'Sa' 288 617 7 '#98a199'; Text $g 'So' 340 617 7 '#98a199'
  RoundRect $g 14 659 362 170 10 '#ffffff' 255 '#e8ece7' 1
  Text $g 'Letzte Bewegungen' 28 674 12 '#293730' $true
  Text $g 'Aktuelle Lageraktivität' 28 693 8 '#98a199'
  Text $g 'Bio-Haferdrink 1L' 28 721 9 '#34443a' $true
  Text $g 'WE-1048 · vor 8 Min.' 28 737 8 '#98a199'
  Text $g '+240 Stk.' 304 727 8 '#617168'
  Line $g 28 754 362 754 '#f0f2ef' 1
  Text $g 'Jute Einkaufstasche' 28 766 9 '#34443a' $true
  Text $g 'AU-2073 · vor 22 Min.' 28 782 8 '#98a199'
  Text $g '−18 Stk.' 310 772 8 '#617168'
  $canvas.Bitmap.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $canvas.Bitmap.Dispose()
}

function SetupWizard([string]$OutPath, [bool]$Login = $false) {
  $canvas = Canvas 1440 900 '#082219'; $g = $canvas.Graphics
  $bg = [System.Drawing.Drawing2D.LinearGradientBrush]::new([System.Drawing.Rectangle]::new(0,0,1440,900),(C '#03150d'),(C '#0c2e31'),[System.Drawing.Drawing2D.LinearGradientMode]::Vertical)
  $g.FillRectangle($bg,0,0,1440,900); $bg.Dispose()
  Glow $g 135 90 730 350 '#14b97e' 82
  Glow $g 720 120 560 280 '#207095' 70
  Glow $g 420 340 740 300 '#30a879' 42
  for ($i=0; $i -lt 22; $i++) { $x=(($i*137)+39)%1440; $y=(($i*83)+27)%900; Dot $g $x $y 2 '#b5f7d1' 105 }
  $cardX = 505; $cardY = if ($Login) { 175 } else { 127 }; $cardH = if ($Login) { 550 } else { 646 }
  RoundRect $g ($cardX+4) ($cardY+14) 430 ($cardH) 16 '#000000' 19
  RoundRect $g $cardX $cardY 430 $cardH 16 '#ffffff' 255 '#e4e9e2' 1
  Logo $g $circleLogo ($cardX+30) ($cardY+28) 52 'circle'
  Text $g 'leafypaw' ($cardX+92) ($cardY+29) 17 '#233d2f' $true
  Text $g 'S Q U I R R E L' ($cardX+93) ($cardY+52) 8 '#7f9588' $true
  $eyebrow = if ($Login) { 'LOKALES KONTO' } else { 'ERSTEINRICHTUNG' }
  $title = if ($Login) { 'Willkommen zurück' } else { 'Squirrel einrichten' }
  $subtitle = if ($Login) { 'Melde dich bei deinem lokalen Arbeitsbereich an.' } else { 'Erstelle das erste Administratorkonto für deinen Arbeitsbereich.' }
  Text $g $eyebrow ($cardX+30) ($cardY+105) 9 '#8d9b91' $true
  Text $g $title ($cardX+30) ($cardY+127) 24 '#20372a' $true
  Text $g $subtitle ($cardX+30) ($cardY+160) 11 '#708077'
  $fields = if ($Login) { @(@('Mandanten-ID','demo-leafypaw'),@('Benutzername','admin')) } else { @(@('Mandanten-ID','demo-leafypaw'),@('Anzeigename','Tris Herp'),@('Benutzername','admin')) }
  $fieldY = $cardY+207
  foreach ($field in $fields) {
    Text $g $field[0] ($cardX+30) $fieldY 10 '#46564c' $true
    RoundRect $g ($cardX+30) ($fieldY+19) 370 40 7 '#ffffff' 255 '#dfe6de' 1
    Text $g $field[1] ($cardX+42) ($fieldY+32) 11 '#20372a'
    $fieldY += 73
  }
  Text $g 'Passwort' ($cardX+30) $fieldY 10 '#46564c' $true
  RoundRect $g ($cardX+30) ($fieldY+19) 370 40 7 '#ffffff' 255 '#dfe6de' 1
  Text $g '••••••••••••' ($cardX+42) ($fieldY+32) 11 '#87938c'
  $fieldY += 72
  if ($Login) { Text $g 'Passwort vergessen?' ($cardX+30) $fieldY 10 '#267c56' $false; $fieldY += 30 }
  RoundRect $g ($cardX+30) $fieldY 370 43 7 '#267c56'
  Text $g $(if ($Login) {'Anmelden'} else {'Admin-Konto erstellen'}) ($cardX+154) ($fieldY+14) 11 '#ffffff' $true
  Text $g 'LeafyPaw · Squirrel · lokale Vorschau' ($cardX+128) ($cardY+$cardH-31) 9 '#8a968e'
  $canvas.Bitmap.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $canvas.Bitmap.Dispose()
}

$screenshotDir = Join-Path $repoRoot 'screenshots'
New-Item -ItemType Directory -Path $screenshotDir -Force | Out-Null
DesktopDashboard (Join-Path $screenshotDir 'squirrel-sidebar-desktop.png')
MobileDashboard (Join-Path $screenshotDir 'squirrel-mobile.png')
SetupWizard (Join-Path $screenshotDir 'squirrel-setup-wizard.png') $false
SetupWizard (Join-Path $screenshotDir 'squirrel-login.png') $true
$circleLogo.Dispose()
$hexLogo.Dispose()
Get-ChildItem -LiteralPath $screenshotDir -Filter '*.png' | Select-Object Name, Length
