param(
  [string]$Action = "send",
  [string]$TextBase64 = "",
  [string]$TextFile = "",
  [switch]$NoSend
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class H3DoubaoWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] public static extern IntPtr SetFocus(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool GetKeyboardState(byte[] lpKeyState);
  [DllImport("user32.dll")] public static extern bool SetKeyboardState(byte[] lpKeyState);
}
"@

function Out-Json($obj) {
  $obj | ConvertTo-Json -Compress -Depth 5 | Write-Output
  exit 0
}
function Fail($msg) { Out-Json @{ ok = $false; error = $msg } }

function Post-Key([IntPtr]$h, [byte]$vk, [int64]$down, [int64]$up) {
  [H3DoubaoWin]::PostMessage($h, 0x0100, [IntPtr]$vk, [IntPtr]$down) | Out-Null
  [H3DoubaoWin]::PostMessage($h, 0x0101, [IntPtr]$vk, [IntPtr]$up) | Out-Null
}

function Post-CtrlKey([IntPtr]$h, [byte]$vk, [int64]$down, [int64]$up) {
  $ks = New-Object byte[] 256
  [H3DoubaoWin]::GetKeyboardState($ks) | Out-Null
  $ks[0x11] = 0x80
  [H3DoubaoWin]::SetKeyboardState($ks) | Out-Null
  Start-Sleep -Milliseconds 40
  Post-Key $h $vk $down $up
  Start-Sleep -Milliseconds 80
  $ks[0x11] = 0
  [H3DoubaoWin]::SetKeyboardState($ks) | Out-Null
}

function Get-EditorText($editor) {
  try {
    $tp = $editor.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
    return [string]$tp.DocumentRange.GetText(-1)
  } catch {
    return ""
  }
}

function Restore-Foreground([IntPtr]$prev, [IntPtr]$self) {
  if ($prev -eq [IntPtr]::Zero -or $prev -eq $self) { return $true }
  if ([H3DoubaoWin]::GetForegroundWindow() -eq $prev) { return $true }
  # ALT 解锁前台切换限制，不打断原窗口最小化状态
  [H3DoubaoWin]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
  [H3DoubaoWin]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 80
  [H3DoubaoWin]::SetForegroundWindow($prev) | Out-Null
  Start-Sleep -Milliseconds 200
  if ([H3DoubaoWin]::GetForegroundWindow() -ne $prev) {
    [H3DoubaoWin]::ShowWindow($prev, 6) | Out-Null
    Start-Sleep -Milliseconds 150
    [H3DoubaoWin]::ShowWindow($prev, 9) | Out-Null
    Start-Sleep -Milliseconds 150
    [H3DoubaoWin]::BringWindowToTop($prev) | Out-Null
    [H3DoubaoWin]::SetForegroundWindow($prev) | Out-Null
    Start-Sleep -Milliseconds 200
  }
  return ([H3DoubaoWin]::GetForegroundWindow() -eq $prev)
}

try {
  $proc = Get-Process -Name Doubao -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -match '豆包' } |
    Sort-Object Id | Select-Object -First 1
  if (-not $proc) {
    $proc = Get-Process -Name Doubao -ErrorAction SilentlyContinue |
      Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  }
  if (-not $proc) { Fail "没找到豆包桌面端窗口，请先打开豆包并停在有输入框的对话页" }

  $h = [IntPtr]$proc.MainWindowHandle
  $fgBefore = [H3DoubaoWin]::GetForegroundWindow()
  if ([H3DoubaoWin]::IsIconic($h) -or -not [H3DoubaoWin]::IsWindowVisible($h)) {
    # 不激活窗口，只显示出来；尽量不打扰用户当前前台窗口
    [H3DoubaoWin]::ShowWindow($h, 4) | Out-Null
    Start-Sleep -Milliseconds 300
  }
  if ([H3DoubaoWin]::IsIconic($h)) {
    Fail "豆包窗口最小化了，请先打开豆包对话页再重试"
  }

  $root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
  $editor = $null
  for ($t = 0; $t -lt 15 -and -not $editor; $t++) {
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    for ($i = 0; $i -lt $all.Count; $i++) {
      $e = $all.Item($i)
      if ($e.Current.ClassName -match 'tiptap|ProseMirror') { $editor = $e; break }
    }
    if (-not $editor) { Start-Sleep -Milliseconds 200 }
  }
  if (-not $editor) { Fail "没找到豆包输入框，请确认豆包停在有输入框的对话页" }

  if ($Action -ne "send") {
    Out-Json @{ ok = $true; hwnd = $h.ToInt64(); title = $proc.MainWindowTitle }
  }

  $pidD = [uint32]0
  $targetThread = [H3DoubaoWin]::GetWindowThreadProcessId($h, [ref]$pidD)
  $curThread = [H3DoubaoWin]::GetCurrentThreadId()
  [H3DoubaoWin]::AttachThreadInput($curThread, $targetThread, $true) | Out-Null
  try {
    [H3DoubaoWin]::SetFocus($h) | Out-Null
    Start-Sleep -Milliseconds 80

    $before = (Get-EditorText $editor).Trim()
    if ($before -and $before -ne "发消息或创建任务... / 使用技能 @ 添加资料") {
      Post-CtrlKey $h 0x41 1966081 3223191553
      Start-Sleep -Milliseconds 80
      Post-Key $h 0x08 917505 3222142977
      Start-Sleep -Milliseconds 150
    }

    $text = if ($TextFile) {
      [System.IO.File]::ReadAllText($TextFile, [System.Text.Encoding]::UTF8)
    } else {
      [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($TextBase64))
    }
    $hadText = $false
    $oldText = ""
    try {
      $old = Get-Clipboard -Format Text -ErrorAction Stop
      if ($null -ne $old) { $hadText = $true; $oldText = [string]$old }
    } catch { }
    try {
      # 豆包输入框一次粘贴过长的文本会整段失败，按 480 字一段分段粘贴
      for ($pos = 0; $pos -lt $text.Length; $pos += 480) {
        $chunk = $text.Substring($pos, [Math]::Min(480, $text.Length - $pos))
        Set-Clipboard -Value $chunk
        Start-Sleep -Milliseconds 120
        Post-CtrlKey $h 0x56 2031617 3223257089
        Start-Sleep -Milliseconds 220
      }
      $normText = ($text.Trim() -replace "\s+", " ")
      $now = ""
      for ($w = 0; $w -lt 40; $w++) {
        $now = (Get-EditorText $editor).Trim()
        if (($now -replace "\s+", " ") -eq $normText) { break }
        Start-Sleep -Milliseconds 150
      }
      if (-not $now -or $now -eq "发消息或创建任务... / 使用技能 @ 添加资料") {
        Fail "把内容粘进豆包输入框失败（输入框还是空的）"
      }
      if (($now -replace "\s+", " ") -ne $normText) {
        Fail "粘进豆包输入框的内容不完整（期望 $($normText.Length) 字，实际 $(($now -replace "\s+", " ").Length) 字）"
      }
    } finally {
      if ($hadText) { try { Set-Clipboard -Value $oldText } catch { } }
    }

    if ($NoSend) {
      Post-CtrlKey $h 0x41 1966081 3223191553
      Start-Sleep -Milliseconds 80
      Post-Key $h 0x08 917505 3222142977
      Start-Sleep -Milliseconds 120
      Out-Json @{ ok = $true; hwnd = $h.ToInt64(); title = $proc.MainWindowTitle; dryRun = $true; chars = $text.Length }
    }

    # 优先用回车发送（PostMessage 不激活窗口）；没发出去再点发送按钮
    $sentBy = "enter"
    Post-Key $h 0x0D 0x001C0001 0xC01C0001
    $afterSend = ""
    for ($w = 0; $w -lt 10; $w++) {
      Start-Sleep -Milliseconds 150
      $afterSend = (Get-EditorText $editor).Trim()
      if (-not $afterSend -or $afterSend -eq "发消息或创建任务... / 使用技能 @ 添加资料") { break }
    }
    if ($afterSend -and $afterSend -ne "发消息或创建任务... / 使用技能 @ 添加资料") {
      $sentBy = "button"
      $sendBtn = $null
      for ($t = 0; $t -lt 20 -and -not $sendBtn; $t++) {
        $cond = New-Object System.Windows.Automation.PropertyCondition(
          [System.Windows.Automation.AutomationElement]::AutomationIdProperty, "flow-end-msg-send")
        $sendBtn = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
        if (-not $sendBtn) { Start-Sleep -Milliseconds 150 }
      }
      if (-not $sendBtn) { Fail "没找到豆包发送按钮" }
      $ip = $sendBtn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
      $ip.Invoke()
      Start-Sleep -Milliseconds 300
    }
    # 万一豆包把自己激活到前台，立刻把原来的前台窗口还回去
    $fgAfterSend = [H3DoubaoWin]::GetForegroundWindow()
    $restored = Restore-Foreground $fgBefore $h
    Out-Json @{ ok = $true; hwnd = $h.ToInt64(); title = $proc.MainWindowTitle; chars = $text.Length; sentBy = $sentBy; restored = $restored }
  } finally {
    [H3DoubaoWin]::AttachThreadInput($curThread, $targetThread, $false) | Out-Null
  }
} catch {
  Fail ("操作豆包窗口失败：" + $_.Exception.Message)
}
