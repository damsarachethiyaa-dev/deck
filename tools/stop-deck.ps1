# Stops Deck (main + helpers). Its electron.exe path resolves through the Halo junction, so match on the user-data dir.
$kids = Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object { $_.CommandLine -match 'Roaming\\Deck' }
$ids = @($kids.ProcessId) + @($kids | ForEach-Object { $_.ParentProcessId } | Sort-Object -Unique) | Where-Object { $_ }
$ids | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }
Get-CimInstance Win32_Process -Filter "Name='DeckHelper.exe'" | Where-Object { $_.ExecutablePath -match '\\Deck\\' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -match 'Deck\\src\\ps\\' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
