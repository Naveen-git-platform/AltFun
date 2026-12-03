# Windows UI Automation helper for `npm run realapptest` (accuracy measurement on real apps).
#
# It asks Windows itself where each button / menu item / link of an app window is, so the
# measurement has GROUND TRUTH that does not depend on any AI. It only reads window and control
# names and rectangles; it never reads text typed into fields, and it saves nothing.
#
# Usage:  powershell -File uia.ps1 -Action <focus|list|close> -TitleLike <regex>
#   focus  brings the window to the front, maximised, and prints its rectangle as JSON
#   list   prints every named, visible control inside the window as JSON (physical pixels)
#   close  closes the window politely (the same as pressing its X)
param(
  [Parameter(Mandatory = $true)][ValidateSet("focus", "list", "close")][string]$Action,
  [Parameter(Mandatory = $true)][string]$TitleLike
)

$ErrorActionPreference = "Stop"

# Report rectangles in physical pixels, whatever the display scaling.
Add-Type -TypeDefinition @"
using System.Runtime.InteropServices;
public static class Dpi {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr handle);
  [DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr handle, int command);
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, int flags, System.UIntPtr extra);
}
"@
[void][Dpi]::SetProcessDPIAware()

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$root = [System.Windows.Automation.AutomationElement]::RootElement
$topLevel = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)

$window = $null
foreach ($candidate in $topLevel) {
  $name = $candidate.Current.Name
  if ($name -and $name -match $TitleLike -and -not $candidate.Current.IsOffscreen) { $window = $candidate; break }
}
if ($null -eq $window) { Write-Output "[]"; [Console]::Error.WriteLine("no window matches: $TitleLike"); exit 3 }

function Get-Rect($element) {
  $r = $element.Current.BoundingRectangle
  return @{ x = [math]::Round($r.X); y = [math]::Round($r.Y); width = [math]::Round($r.Width); height = [math]::Round($r.Height) }
}

if ($Action -eq "close") {
  $pattern = $null
  if ($window.TryGetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern, [ref]$pattern)) { $pattern.Close() }
  Write-Output "{}"
  exit 0
}

if ($Action -eq "focus") {
  $pattern = $null
  if ($window.TryGetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern, [ref]$pattern)) {
    try { $pattern.SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Maximized) } catch { }
  }
  $handle = [System.IntPtr]$window.Current.NativeWindowHandle
  [void][Dpi]::ShowWindow($handle, 3)
  try { $window.SetFocus() } catch { }
  [void][Dpi]::SetForegroundWindow($handle)
  Start-Sleep -Milliseconds 700
  if ([Dpi]::GetForegroundWindow() -ne $handle) {
    # Windows can refuse to raise a window from a background process; a harmless Alt press lifts that block.
    [Dpi]::keybd_event(0x12, 0, 0, [System.UIntPtr]::Zero); [Dpi]::keybd_event(0x12, 0, 2, [System.UIntPtr]::Zero)
    [void][Dpi]::SetForegroundWindow($handle)
    Start-Sleep -Milliseconds 700
  }
  $out = Get-Rect $window
  $out.title = $window.Current.Name
  $out.foreground = ([Dpi]::GetForegroundWindow() -eq $handle)
  $out | ConvertTo-Json -Compress
  exit 0
}

# list
$wanted = @("Button", "MenuItem", "TabItem", "ListItem", "Hyperlink", "CheckBox", "RadioButton", "ComboBox", "TreeItem", "SplitButton", "Edit", "Text", "DataItem", "Image")
$windowRect = $window.Current.BoundingRectangle
$all = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$items = New-Object System.Collections.Generic.List[object]
foreach ($element in $all) {
  try {
    $current = $element.Current
    if ($current.IsOffscreen) { continue }
    $name = $current.Name
    if ([string]::IsNullOrWhiteSpace($name)) { continue }
    $type = $current.ControlType.ProgrammaticName -replace "^ControlType\.", ""
    if ($wanted -notcontains $type) { continue }
    $r = $current.BoundingRectangle
    if ($r.IsEmpty -or $r.Width -lt 1 -or $r.Height -lt 1) { continue }
    $items.Add(@{ name = $name; type = $type; x = [math]::Round($r.X); y = [math]::Round($r.Y); width = [math]::Round($r.Width); height = [math]::Round($r.Height) })
  } catch { }
}
@{ window = (Get-Rect $window); elements = $items } | ConvertTo-Json -Compress -Depth 5
