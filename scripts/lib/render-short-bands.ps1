<#
  Render the two reusable branded strips overlaid at the top of every Short.

  Same visual language as thumbnail-render.ps1: yellow Impact kicker, red accent
  rule, dark background. Opaque PNG (no alpha) so ffmpeg's overlay is trivial
  and always works, regardless of the source video's pixel format.

  Usage:
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\lib\render-short-bands.ps1
#>
param([string]$OutDir = (Join-Path $PSScriptRoot "..\assets"))

Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = "Stop"

$W = 1080
$H = 150

function New-Band([string]$Label, [string]$AccentHex, [string]$FileName) {
  $bmp = [System.Drawing.Bitmap]::new($W, $H)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAlias

  # dark band
  $bg = [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml("#0B0B0B"))
  $g.FillRectangle($bg, 0, 0, $W, $H)
  $bg.Dispose()

  # accent rule along the bottom edge
  $accent = [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml($AccentHex))
  $g.FillRectangle($accent, 0, ($H - 8), $W, 8)
  $accent.Dispose()

  $font = [System.Drawing.Font]::new("Impact", [float]64, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
  $fmt = [System.Drawing.StringFormat]::GenericTypographic
  $tw = [double]$g.MeasureString($Label, $font, 4000, $fmt).Width
  $x = [float](($W - $tw) / 2)
  $y = [float]16

  # soft shadow, then fill
  $shadowFont = $font
  $shadow = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(255, 0, 0, 0))
  $g.DrawString($Label, $shadowFont, $shadow, ($x + 3), ($y + 4), $fmt)
  $shadow.Dispose()
  $fill = [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml("#FFD400"))
  $g.DrawString($Label, $font, $fill, $x, $y, $fmt)
  $fill.Dispose()

  $font.Dispose()
  $g.Dispose()

  if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
  $out = Join-Path $OutDir $FileName
  $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Write-Output ("{0}  {1}x{2}" -f $out, $W, $H)
}

New-Band "NO EXPLANATION" "#E53935" "short-band-main.png"
New-Band "TEENAGE VOICE" "#E53935" "short-band-teenage.png"
