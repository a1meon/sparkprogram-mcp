# Reads single frames of a remote film and returns one labelled sheet. The
# parent supplies a verified source via stdin. Nothing is written to disk.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore,WindowsBase
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$p = [Console]::In.ReadLine() | ConvertFrom-Json
$culture = [Globalization.CultureInfo]::InvariantCulture
function Send-Spark($value) { [Console]::WriteLine(($value | ConvertTo-Json -Compress)) }
function Wait-Spark([int] $limit, [scriptblock] $until) {
  $watch = [Diagnostics.Stopwatch]::StartNew()
  while ($watch.ElapsedMilliseconds -lt $limit -and !(& $until)) {
    [Windows.Threading.Dispatcher]::CurrentDispatcher.Invoke([Action]{}, [Windows.Threading.DispatcherPriority]::Background)
    Start-Sleep -Milliseconds 15
  }
}
$script:opened = $false
$script:failed = $false
$player = [Windows.Media.MediaPlayer]::new()
$player.IsMuted = $true
$player.ScrubbingEnabled = $true
$player.add_MediaOpened({ $script:opened = $true })
$player.add_MediaFailed({ $script:failed = $true })
try {
  $player.Open([Uri]$p.url)
  $player.Pause()
  Wait-Spark 20000 { $script:opened -or $script:failed }
  if (!$script:opened -or !$player.NaturalDuration.HasTimeSpan -or !$player.NaturalVideoWidth) {
    Send-Spark @{ error = 'open' }
    return
  }
  $duration = $player.NaturalDuration.TimeSpan.TotalSeconds
  $from = [Math]::Min([double]$p.start, $duration)
  $to = $duration
  if ($p.end) { $to = [Math]::Min([double]$p.end, $duration) }
  if ($to - $from -lt 0.01) { Send-Spark @{ error = 'range'; duration = $duration }; return }
  $shots = @($p.shots | Where-Object { $null -ne $_ })
  $points = @()
  if ($p.per) {
    for ($k = 0; $k -lt $shots.Count; $k++) {
      $s = [double]$shots[$k]
      $e = $duration
      if ($k + 1 -lt $shots.Count) { $e = [double]$shots[$k + 1] }
      for ($i = 0; $i -lt $p.per; $i++) { if ($s -lt $duration) { $points += $s + ($e - $s) * ($i + 0.5) / $p.per } }
    }
  } else {
    for ($i = 0; $i -lt $p.count; $i++) { $points += $from + ($to - $from) * ($i + 0.5) / $p.count }
  }
  $w = $player.NaturalVideoWidth
  $h = $player.NaturalVideoHeight
  $n = $points.Count
  $cols = 1
  $scale = 0.0
  for ($c = 1; $c -le $n; $c++) {
    $s = [Math]::Min(1.0, [Math]::Min($p.side / ($c * $w), $p.side / ([Math]::Ceiling($n / $c) * $h)))
    if ($s -gt $scale + 0.000001) { $scale = $s; $cols = $c }
  }
  $cw = [Math]::Max(1, [Math]::Floor($w * $scale))
  $ch = [Math]::Max(1, [Math]::Floor($h * $scale))
  $rows = [Math]::Ceiling($n / $cols)
  $shown = $false
  $pictures = @()
  foreach ($at in $points) {
    $player.Position = [TimeSpan]::FromSeconds($at)
    Wait-Spark 300 { $false }
    Wait-Spark 5000 { !$player.IsBuffering }
    for ($try = 0; $try -lt 6; $try++) {
      $visual = [Windows.Media.DrawingVisual]::new()
      $dc = $visual.RenderOpen()
      $dc.DrawVideo($player, [Windows.Rect]::new(0, 0, $cw, $ch))
      $dc.Close()
      $bitmap = [Windows.Media.Imaging.RenderTargetBitmap]::new($cw, $ch, 96, 96, [Windows.Media.PixelFormats]::Pbgra32)
      $bitmap.Render($visual)
      $pixel = [byte[]]::new(4)
      $bitmap.CopyPixels([Windows.Int32Rect]::new([int]($cw / 2), [int]($ch / 2), 1, 1), $pixel, 4, 0)
      if ($pixel[3] -gt 0) { $shown = $true; break }
      Wait-Spark 200 { $false }
    }
    $pictures += $bitmap
  }
  if (!$shown) { Send-Spark @{ error = 'frames' }; return }
  $size = [Math]::Max(13, [Math]::Round([Math]::Min($cw, $ch) / 16))
  $face = [Windows.Media.Typeface]::new('Segoe UI')
  $shade = [Windows.Media.SolidColorBrush]::new([Windows.Media.Color]::FromArgb(178, 0, 0, 0))
  $sheet = [Windows.Media.DrawingVisual]::new()
  $dc = $sheet.RenderOpen()
  $dc.DrawRectangle([Windows.Media.Brushes]::Black, $null, [Windows.Rect]::new(0, 0, $cw * $cols, $ch * $rows))
  for ($i = 0; $i -lt $n; $i++) {
    $x = ($i % $cols) * $cw
    $y = [Math]::Floor($i / $cols) * $ch
    # A still for a new video has no frame and no label.
    if ($p.plain) { $dc.DrawImage($pictures[$i], [Windows.Rect]::new($x, $y, $cw, $ch)); continue }
    $dc.DrawImage($pictures[$i], [Windows.Rect]::new($x + 1, $y + 1, $cw - 2, $ch - 2))
    $label = ' ' + $points[$i].ToString('0.0', $culture) + 's'
    $shot = @($shots | Where-Object { $points[$i] -ge $_ }).Count
    if ($shot) { $label += ' #' + $shot }
    $text = [Windows.Media.FormattedText]::new($label + ' ', $culture, [Windows.FlowDirection]::LeftToRight, $face, $size, [Windows.Media.Brushes]::White)
    $dc.DrawRectangle($shade, $null, [Windows.Rect]::new($x + 5, $y + 5, $text.WidthIncludingTrailingWhitespace, $text.Height))
    $dc.DrawText($text, [Windows.Point]::new($x + 5, $y + 5))
  }
  $dc.Close()
  $page = [Windows.Media.Imaging.RenderTargetBitmap]::new($cw * $cols, $ch * $rows, 96, 96, [Windows.Media.PixelFormats]::Pbgra32)
  $page.Render($sheet)
  $encoder = [Windows.Media.Imaging.JpegBitmapEncoder]::new()
  $encoder.QualityLevel = 80
  if ($p.plain) { $encoder.QualityLevel = 94 }
  $encoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($page))
  $memory = [IO.MemoryStream]::new()
  $encoder.Save($memory)
  Send-Spark @{
    duration = $duration
    times = @($points | ForEach-Object { [Math]::Round($_, 2) })
    columns = $cols
    jpeg = [Convert]::ToBase64String($memory.ToArray())
  }
} finally { $player.Close() }
