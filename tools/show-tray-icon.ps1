# Makes Windows 11 show Deck's tray icon on the taskbar instead of in the hidden-icons (^) flyout.
# Windows keeps one entry per tray icon under HKCU\Control Panel\NotifyIconSettings; IsPromoted = 1 means "show".
$root = 'HKCU:\Control Panel\NotifyIconSettings'
$found = 0
Get-ChildItem $root -ErrorAction SilentlyContinue | ForEach-Object {
  $p = Get-ItemProperty $_.PSPath
  # Deck runs on the Electron in D:\Clude\Halo (linked into Deck\node_modules), so Windows files its icon under that exe.
  if ($p.ExecutablePath -match '\\Programs\\Deck\\Deck\.exe$' -or $p.ExecutablePath -match '\\Clude\\(Halo|Deck)\\node_modules\\electron\\dist\\electron\.exe$' -or "$($p.InitialTooltip)" -like 'Deck*') {
    Set-ItemProperty $_.PSPath -Name IsPromoted -Value 1 -Type DWord
    $found++
    "Shown on taskbar: $($p.InitialTooltip)  [$($_.PSChildName)]"
  }
}
if (-not $found) { 'No Deck tray entry found yet. Start Deck once, then run this again.' }
