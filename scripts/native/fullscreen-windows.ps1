# A borderless video surface on the monitor that contains the pointer.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework,PresentationCore,System.Windows.Forms
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$p = [Console]::In.ReadLine() | ConvertFrom-Json
$screen = [System.Windows.Forms.Screen]::FromPoint([System.Windows.Forms.Cursor]::Position)
$window = [System.Windows.Window]::new()
$window.Title = 'SparkAI'
$window.WindowStyle = 'None'
$window.ResizeMode = 'NoResize'
$window.WindowStartupLocation = 'Manual'
$window.Background = [Windows.Media.Brushes]::Black
$window.Topmost = $true
$window.ShowInTaskbar = $false
$video = [Windows.Controls.MediaElement]::new()
$video.LoadedBehavior = 'Manual'
$video.UnloadedBehavior = 'Close'
$video.Stretch = 'Uniform'
$video.Volume = $p.volume
$video.IsMuted = $p.muted
$window.Content = $video
$clock = [Windows.Threading.DispatcherTimer]::new()
$clock.Interval = [TimeSpan]::FromMilliseconds(16)
$script:playing = $true
$script:endTime = [double]::PositiveInfinity
function Set-SparkPosition([double] $second) {
  $video.Position = [TimeSpan]::FromSeconds([Math]::Max([double]$p.start,[Math]::Min($script:endTime - 0.02,$second)))
  if ($script:playing) { $video.Play() }
}
function Switch-SparkPlayback {
  $script:playing = !$script:playing
  if ($script:playing) { $video.Play() } else { $video.Pause() }
}
$window.Add_SourceInitialized({
  $scale = [Windows.PresentationSource]::FromVisual($window).CompositionTarget.TransformFromDevice
  $window.Left = $screen.Bounds.Left * $scale.M11
  $window.Top = $screen.Bounds.Top * $scale.M22
  $window.Width = $screen.Bounds.Width * $scale.M11
  $window.Height = $screen.Bounds.Height * $scale.M22
  $window.WindowState = 'Maximized'
})
$window.Add_PreviewKeyDown({
  param($sender,$event)
  switch ($event.Key) {
    Escape { $window.Close() }
    Space { if (!$event.IsRepeat) { Switch-SparkPlayback } }
    M { $video.IsMuted = !$video.IsMuted }
    Left { Set-SparkPosition ($video.Position.TotalSeconds - 1) }
    Right { Set-SparkPosition ($video.Position.TotalSeconds + 1) }
  }
})
$window.Add_MouseLeftButtonDown({
  param($sender,$event)
  if ($event.ClickCount -gt 1) { $window.Close() } else { Switch-SparkPlayback }
})
$video.Add_MediaOpened({
  if ($video.NaturalDuration.HasTimeSpan) { $script:endTime = $video.NaturalDuration.TimeSpan.TotalSeconds }
  if ($null -ne $p.end) { $script:endTime = [Math]::Min($script:endTime,[double]$p.end) }
  if ($script:endTime -le $p.start) { $window.Close(); return }
  $video.SpeedRatio = $p.rate
  Set-SparkPosition $p.position
  $clock.Start()
  [Console]::WriteLine('ready')
})
$video.Add_MediaFailed({ $window.Close() })
$video.Add_MediaEnded({ Set-SparkPosition $p.start })
$clock.Add_Tick({
  if ($script:playing -and $video.Position.TotalSeconds -ge ($script:endTime - 0.012)) { Set-SparkPosition $p.start }
})
$window.Add_Loaded({ $null = $window.Activate(); $video.Source = [Uri]$p.url; $video.Play() })
try { $null = $window.ShowDialog() } finally { $clock.Stop(); $video.Close() }
