# Runs the prover and stops it before it fills the computer's memory. usage: powershell -File measure.ps1
$p = Start-Process -FilePath "$PSScriptRoot\target\release\titian-zk.exe" -WorkingDirectory $PSScriptRoot -PassThru -NoNewWindow -RedirectStandardOutput "$PSScriptRoot\target\out.log" -RedirectStandardError "$PSScriptRoot\target\err.log"
$null = $p.Handle; [double]$peak = 0; [double]$min = 99; $t = Get-Date
while (-not $p.HasExited -and ((Get-Date) - $t).TotalSeconds -lt 100) {
  $p.Refresh(); $peak = [math]::Max($peak, [double]($p.PeakWorkingSet64 / 1GB))
  [double]$free = (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1MB; $min = [math]::Min($min, $free)
  if ($free -lt 0.35) { Stop-Process -Id $p.Id -Force; "stopped: memory nearly full"; break }
  Start-Sleep -Milliseconds 400
}
if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force; "stopped: over time" }
"peak {0:N2} GB, lowest free {1:N2} GB, {2:N0} s" -f $peak, $min, ((Get-Date) - $t).TotalSeconds
Get-Content "$PSScriptRoot\target\out.log", "$PSScriptRoot\target\err.log"
