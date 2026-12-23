# Turns on OBS's built-in remote control (WebSocket server) so Deck's stream card can talk to OBS.
# Keeps the existing port and password. OBS must be closed (it rewrites this file when it exits).
$f = Join-Path $env:APPDATA 'obs-studio\plugin_config\obs-websocket\config.json'
if (Get-Process obs64, obs32 -ErrorAction SilentlyContinue) { 'OBS is running: close OBS first, then run this again.'; exit 1 }
if (-not (Test-Path $f)) { 'OBS WebSocket config not found.'; exit 1 }
Copy-Item $f "$f.before-deck" -Force
$j = Get-Content $f -Raw | ConvertFrom-Json
$j.server_enabled = $true
$j | ConvertTo-Json -Depth 5 | Out-File $f -Encoding ascii
$k = Get-Content $f -Raw | ConvertFrom-Json
"enabled=$($k.server_enabled) port=$($k.server_port) auth=$($k.auth_required) passwordKept=$([bool]$k.server_password)  (backup: config.json.before-deck)"
