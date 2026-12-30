# Windows PowerShell 5.1, WinForms. Transport is a private pair of anonymous pipes.
$ErrorActionPreference = 'Stop'
if (-not [Console]::IsInputRedirected -or -not [Console]::IsOutputRedirected) { exit 1 }
$inPipe = [Console]::OpenStandardInput()
if ($inPipe.ReadByte() -ne 71) { exit 1 }
$outPipe = [System.IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Text.UTF8Encoding]::new($false))
$outPipe.AutoFlush = $true
# The installer intentionally passes a limited environment. Use framework
# assemblies directly so opening the form never waits on module discovery.
$null = [Reflection.Assembly]::Load('System.Windows.Forms, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089')
$null = [Reflection.Assembly]::Load('System.Drawing, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a')
$null = [Reflection.Assembly]::Load('System.Web.Extensions, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35')
$json = [System.Web.Script.Serialization.JavaScriptSerializer]::new()
[System.Windows.Forms.Application]::EnableVisualStyles()
$form = [System.Windows.Forms.Form]::new()
$form.SuspendLayout()
$form.Text = 'SparkProgram MCP'
$form.AutoScaleDimensions = [Drawing.SizeF]::new(96, 96)
$form.AutoScaleMode = 'Dpi'
$form.ClientSize = [Drawing.Size]::new(452, 376)
$form.Font = [Drawing.Font]::new('Microsoft YaHei UI', 10)
$form.BackColor = [Drawing.Color]::White
$form.ForeColor = [Drawing.Color]::FromArgb(25, 33, 46)
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.ShowIcon = $false
$form.StartPosition = 'CenterScreen'

function Add-SparkControl($Control, $Text, $X, $Y, $Width, $Height) {
  $Control.Text = $Text
  $Control.SetBounds($X, $Y, $Width, $Height)
  $form.Controls.Add($Control)
  return $Control
}
function Add-SparkLabel($Text, $Y, $Height) {
  $label = Add-SparkControl ([System.Windows.Forms.Label]::new()) $Text 28 $Y 396 $Height
  $label.TextAlign = 'MiddleLeft'
  $label.UseMnemonic = $false
  return $label
}
$muted = [Drawing.Color]::FromArgb(77, 90, 109)
$title = Add-SparkLabel '登录 SparkAI' 20 38
$title.Font = [Drawing.Font]::new($form.Font.FontFamily, 17, [Drawing.FontStyle]::Bold)
$service = Add-SparkLabel '非官方客户端  ·  仅连接 https://apis.sparkprogram.cn' 59 26
$service.Font = [Drawing.Font]::new($form.Font.FontFamily, 9)
$service.ForeColor = $muted
$null = Add-SparkLabel '账号' 101 24
$account = Add-SparkControl ([System.Windows.Forms.TextBox]::new()) '' 30 131 392 28
$account.TabIndex = 0
$null = Add-SparkLabel '密码' 174 24
$password = Add-SparkControl ([System.Windows.Forms.TextBox]::new()) '' 30 204 392 28
$password.TabIndex = 1
$password.UseSystemPasswordChar = $true
$status = Add-SparkLabel '本机只保存会话信息，不保存密码。' 244 48
$status.ForeColor = $muted
$cancel = Add-SparkControl ([System.Windows.Forms.Button]::new()) '取消' 218 309 96 38
$cancel.TabIndex = 3
$cancel.FlatStyle = 'Flat'
$cancel.FlatAppearance.BorderColor = [Drawing.Color]::LightGray
$submit = Add-SparkControl ([System.Windows.Forms.Button]::new()) '登录' 326 309 96 38
$submit.TabIndex = 2
$submit.FlatStyle = 'Flat'
$submit.FlatAppearance.BorderSize = 0
$submit.BackColor = [Drawing.Color]::FromArgb(0, 94, 177)
$submit.ForeColor = [Drawing.Color]::White
$form.AcceptButton = $submit
$form.CancelButton = $cancel
$form.ActiveControl = $account
$form.ResumeLayout($true)

$messages = @{
  A = '登录未通过，请检查账号和密码后重试。'
  V = '无法验证账号权限，请检查空间权限后重试。'
  N = '无法连接 SparkAI 或响应异常，请稍后再试。'
  W = '无法保存会话，请检查本机目录权限。'
}
$state = @{ busy = $false; saved = $false; buffer = [byte[]]::new(1) }
$timer = [System.Windows.Forms.Timer]::new()
$timer.Interval = 75
$state.read = $inPipe.ReadAsync($state.buffer, 0, 1)
$timer.Add_Tick({
  if (-not $state.read.IsCompleted) { return }
  if ($state.read.IsFaulted -or $state.read.Result -ne 1) { $form.Close(); return }
  $code = [string][char]$state.buffer[0]
  if ($code -eq 'S' -and $state.busy) {
    $state.saved = $true
    $form.Close()
    return
  }
  if (-not $messages.ContainsKey($code)) { $form.Close(); return }
  $state.busy = $false
  $account.Enabled = $password.Enabled = $submit.Enabled = $true
  $submit.Text = '登录'
  $status.ForeColor = [Drawing.Color]::Firebrick
  $status.Text = $messages[$code]
  $null = $password.Focus()
  $state.read = $inPipe.ReadAsync($state.buffer, 0, 1)
})
$submit.Add_Click({
  if ($state.busy) { return }
  if (-not $account.Text.Trim() -or -not $password.Text) {
    $status.ForeColor = [Drawing.Color]::Firebrick
    $status.Text = '请填写账号和密码。'
    if ($account.Text.Trim()) { $null = $password.Focus() } else { $null = $account.Focus() }
    return
  }
  $state.busy = $true
  $account.Enabled = $password.Enabled = $submit.Enabled = $false
  $submit.Text = '验证中…'
  $status.ForeColor = $muted
  $status.Text = '正在验证账号并保存本机会话…'
  $outPipe.WriteLine($json.Serialize(@{account = $account.Text.Trim(); password = $password.Text}))
  $password.Clear()
})
$cancel.Add_Click({ $form.Close() })
$form.Add_FormClosed({
  $timer.Stop()
  $password.Clear()
  if (-not $state.saved) { try { $outPipe.WriteLine('cancel') } catch {} }
})
# Add-Type by name would first search every installed module, which can take half
# a minute. Load its assembly directly, and before the window is on screen.
$native = $null
try {
  Import-Module -Assembly ([Reflection.Assembly]::Load('Microsoft.PowerShell.Commands.Utility, Version=3.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35'))
  $native = Add-Type -Namespace SparkLogin -Name Native -PassThru -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
[DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
[DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint thread);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformationW(IntPtr item, int index, System.Text.StringBuilder text, int size, out int needed);
public static string DesktopName() {
  var text = new System.Text.StringBuilder(256);
  int needed;
  return GetUserObjectInformationW(GetThreadDesktop(GetCurrentThreadId()), 2, text, 512, out needed) ? text.ToString() : "";
}
'@
} catch {}
# The first ShowWindow call obeys the hidden start-up flag of this process, and a
# sandbox may run it on a private desktop. Show it again and check both.
function Test-SparkVisible {
  try {
    $null = $native::ShowWindow($form.Handle, 5)
    $null = $native::SetForegroundWindow($form.Handle)
    return $native::IsWindowVisible($form.Handle) -and $native::DesktopName() -eq 'Default'
  } catch {
    # Without the check, at least undo the hidden start-up flag.
    $form.Hide()
    $form.Show()
    return $true
  }
}
$form.Add_Shown({
  if (-not (Test-SparkVisible)) {
    $state.saved = $true
    $outPipe.WriteLine('hidden')
    $form.Close()
    return
  }
  # Come to the front once, without staying above other windows.
  $form.TopMost = $true
  $form.Activate()
  $form.TopMost = $false
  $outPipe.WriteLine('ready')
  $timer.Start()
})
try { [System.Windows.Forms.Application]::Run($form) }
finally { $timer.Dispose(); $form.Dispose(); $outPipe.Dispose() }
