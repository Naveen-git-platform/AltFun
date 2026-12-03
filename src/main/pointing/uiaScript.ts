/**
 * The Windows UI Automation helper, as a PowerShell script that lives INSIDE the app (no separate file to
 * ship or to write to disk: it is handed to PowerShell on the command line, encoded).
 *
 * It stays running and answers one-line commands on stdin with one-line results on stdout:
 *   snapshot <id> <ownPid> <maxElements>   the named controls of the foreground window (names are base64 UTF-8,
 *                                         so no character can break the line), in PHYSICAL pixels
 *   find <id> <ownPid> <base64 phrase>     the rectangles of that phrase in the foreground window's text
 *                                         (UI Automation TextPattern: Notepad, Word, browsers with accessibility on...)
 *   quit
 *
 * It only reads window and control names and rectangles. It never reads what is typed into a field, never
 * writes a file, and ignores AltFun's own windows (ownPid). Results go to AltFun's memory and nowhere else.
 */
export const UIA_SERVICE_SCRIPT = String.raw`$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
function ConvertTo-B64([string]$text) { return [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($text)) }
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class AltFunWin {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint processId);
}
"@
[void][AltFunWin]::SetProcessDPIAware()
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$AE = [System.Windows.Automation.AutomationElement]
$types = [System.Windows.Automation.ControlType]
$wanted = @($types::Button, $types::MenuItem, $types::TabItem, $types::ListItem, $types::Hyperlink, $types::CheckBox, $types::RadioButton, $types::ComboBox, $types::TreeItem, $types::SplitButton, $types::Edit, $types::Text, $types::DataItem, $types::Image)
$typeConditions = @()
foreach ($t in $wanted) { $typeConditions += New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, $t) }
$typeOr = New-Object System.Windows.Automation.OrCondition($typeConditions)
$onscreen = New-Object System.Windows.Automation.PropertyCondition($AE::IsOffscreenProperty, $false)
$snapshotCondition = New-Object System.Windows.Automation.AndCondition($onscreen, $typeOr)

function Get-ForegroundWindowElement([uint32]$ownPid) {
  $handle = [AltFunWin]::GetForegroundWindow()
  if ($handle -eq [IntPtr]::Zero) { return $null }
  [uint32]$processId = 0
  [void][AltFunWin]::GetWindowThreadProcessId($handle, [ref]$processId)
  if ($processId -eq $ownPid) { return $null }
  return $AE::FromHandle($handle)
}

function Out-Result($id, $payload) {
  $payload.id = $id
  [Console]::Out.WriteLine("RESULT " + ($payload | ConvertTo-Json -Compress -Depth 5))
  [Console]::Out.Flush()
}

function Invoke-Snapshot($id, [uint32]$ownPid, [int]$maxElements) {
  $window = Get-ForegroundWindowElement $ownPid
  if ($null -eq $window) { Out-Result $id @{ window = $null; elements = @() }; return }
  $rootRect = $window.Current.BoundingRectangle
  $title = $window.Current.Name
  $cache = New-Object System.Windows.Automation.CacheRequest
  $cache.Add($AE::NameProperty); $cache.Add($AE::BoundingRectangleProperty); $cache.Add($AE::ControlTypeProperty)
  $cache.AutomationElementMode = [System.Windows.Automation.AutomationElementMode]::None
  $activation = $cache.Activate()
  try {
    $found = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $snapshotCondition)
    $items = New-Object System.Collections.Generic.List[object]
    foreach ($element in $found) {
      $cached = $element.Cached
      $name = $cached.Name
      if ([string]::IsNullOrWhiteSpace($name)) { continue }
      $r = $cached.BoundingRectangle
      if ($r.IsEmpty -or $r.Width -lt 2 -or $r.Height -lt 2) { continue }
      if ($name.Length -gt 140) { $name = $name.Substring(0, 140) }
      $type = $cached.ControlType.ProgrammaticName -replace "^ControlType\.", ""
      $items.Add(@{ b = (ConvertTo-B64 $name); t = $type; x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height })
      if ($items.Count -ge $maxElements) { break }
    }
    Out-Result $id @{ window = @{ b = (ConvertTo-B64 $title); x = [int]$rootRect.X; y = [int]$rootRect.Y; w = [int]$rootRect.Width; h = [int]$rootRect.Height }; elements = $items.ToArray() }
  } finally { $activation.Dispose() }
}

function Invoke-Find($id, [uint32]$ownPid, [string]$phrase) {
  $window = Get-ForegroundWindowElement $ownPid
  if ($null -eq $window) { Out-Result $id @{ rects = @() }; return }
  $cond = New-Object System.Windows.Automation.PropertyCondition($AE::IsTextPatternAvailableProperty, $true)
  $rects = New-Object System.Collections.Generic.List[object]
  $candidates = New-Object System.Collections.Generic.List[object]
  $candidates.Add($window)
  foreach ($e in $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)) { $candidates.Add($e) }
  foreach ($candidate in $candidates) {
    $pattern = $null
    if (-not $candidate.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) { continue }
    try {
      $range = $pattern.DocumentRange.FindText($phrase, $false, $true)
      if ($null -eq $range) { continue }
      foreach ($r in $range.GetBoundingRectangles()) {
        if ($r.Width -ge 2 -and $r.Height -ge 2) { $rects.Add(@{ x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height }) }
      }
    } catch { }
    if ($rects.Count -gt 0) { break }
  }
  Out-Result $id @{ rects = $rects.ToArray() }
}

[Console]::Out.WriteLine("READY"); [Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $parts = $line.Split(" ", 4)
  try {
    switch ($parts[0]) {
      "snapshot" { Invoke-Snapshot $parts[1] ([uint32]$parts[2]) ([int]$parts[3]) }
      "find" { Invoke-Find $parts[1] ([uint32]$parts[2]) ([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[3]))) }
      "quit" { break }
    }
  } catch {
    [Console]::Out.WriteLine("RESULT " + (@{ id = $parts[1]; error = $_.Exception.Message } | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
  }
}
`;
