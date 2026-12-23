# Lists Windows' stored tray-icon entries for Electron apps (read only).
Get-ChildItem 'HKCU:\Control Panel\NotifyIconSettings' -ErrorAction SilentlyContinue | ForEach-Object {
  $p = Get-ItemProperty $_.PSPath
  if ($p.ExecutablePath -match 'electron|deck|halo') {
    '{0}  promoted={1}  tip="{2}"  exe={3}' -f $_.PSChildName, $p.IsPromoted, $p.InitialTooltip, $p.ExecutablePath
  }
}
