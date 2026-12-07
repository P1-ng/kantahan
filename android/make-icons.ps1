# Draws the app icon (192x192) and the Android TV banner (320x180) as PNGs.
param([string]$ResDir = (Join-Path $PSScriptRoot 'res'))
Add-Type -AssemblyName System.Drawing

function New-Brush($w, $h) {
  $rect = New-Object System.Drawing.Rectangle 0, 0, $w, $h
  New-Object System.Drawing.Drawing2D.LinearGradientBrush $rect, ([System.Drawing.Color]::FromArgb(255, 255, 207, 51)), ([System.Drawing.Color]::FromArgb(255, 255, 79, 139)), 35
}
$bg = [System.Drawing.Color]::FromArgb(255, 20, 11, 38)

# ---- launcher icon
New-Item -ItemType Directory -Force (Join-Path $ResDir 'mipmap-xxxhdpi') | Out-Null
$bmp = New-Object System.Drawing.Bitmap 192, 192
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'; $g.TextRenderingHint = 'AntiAliasGridFit'
$g.Clear([System.Drawing.Color]::Transparent)
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$r = 42; $path.AddArc(0, 0, $r, $r, 180, 90); $path.AddArc(192 - $r, 0, $r, $r, 270, 90); $path.AddArc(192 - $r, 192 - $r, $r, $r, 0, 90); $path.AddArc(0, 192 - $r, $r, $r, 90, 90); $path.CloseFigure()
$g.FillPath((New-Object System.Drawing.SolidBrush $bg), $path)
$brush = New-Brush 192 192
$g.FillEllipse($brush, 74, 24, 82, 82)                                  # mic head
$pen = New-Object System.Drawing.Pen $brush, 22; $pen.StartCap = 'Round'; $pen.EndCap = 'Round'
$g.DrawLine($pen, 84, 98, 38, 158)                                       # mic handle
$grill = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(70, 20, 11, 38)), 5
$g.DrawLine($grill, 92, 44, 138, 90); $g.DrawLine($grill, 88, 62, 120, 94); $g.DrawLine($grill, 110, 40, 142, 72)
$bmp.Save((Join-Path $ResDir 'mipmap-xxxhdpi\ic_launcher.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()

# ---- Android TV banner
New-Item -ItemType Directory -Force (Join-Path $ResDir 'drawable-xhdpi') | Out-Null
$bmp = New-Object System.Drawing.Bitmap 320, 180
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'; $g.TextRenderingHint = 'AntiAliasGridFit'
$g.Clear($bg)
$brush = New-Brush 320 180
$g.FillEllipse($brush, 26, 52, 52, 52)
$pen = New-Object System.Drawing.Pen $brush, 14; $pen.StartCap = 'Round'; $pen.EndCap = 'Round'
$g.DrawLine($pen, 34, 96, 16, 132)
$font = New-Object System.Drawing.Font 'Segoe UI', 34, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
$g.DrawString('Kantahan', $font, $brush, 92, 56)
$small = New-Object System.Drawing.Font 'Segoe UI', 15, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
$g.DrawString('Home videoke', $small, (New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 182, 168, 212))), 96, 102)
$bmp.Save((Join-Path $ResDir 'drawable-xhdpi\banner.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
"icons written to $ResDir"
