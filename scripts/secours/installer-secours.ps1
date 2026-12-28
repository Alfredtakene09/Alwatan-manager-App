# Installe la surveillance de la cle USB (toutes les 2 minutes). A lancer sur LES DEUX PC.
#   .\scripts\secours\installer-secours.ps1
#   .\scripts\secours\installer-secours.ps1 -Uninstall
param([switch]$Uninstall)

$ErrorActionPreference = 'Stop'
$TaskName = 'Alwatan-Secours-Cle-USB'

if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "Surveillance desinstallee ($TaskName)." -ForegroundColor Green
    exit 0
}

$vbs = Join-Path $PSScriptRoot 'surveiller-cle-usb.vbs'
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "//B `"$vbs`"" -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
    -RepetitionInterval (New-TimeSpan -Minutes 2) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
    -Principal $principal -Description 'Recupere automatiquement la sauvegarde Alwatan de la cle USB' -Force | Out-Null

Write-Host "Surveillance de la cle USB installee ($TaskName, toutes les 2 minutes)." -ForegroundColor Green
Write-Host 'Journal : runtime\logs\secours.log'

$ip = Get-NetIPAddress -AddressFamily IPv4 -IPAddress '192.168.1.175' -ErrorAction SilentlyContinue
if (-not $ip -or $ip.PrefixOrigin -ne 'Manual') {
    Write-Host 'ATTENTION : ce PC n''a pas l''adresse fixe 192.168.1.175.' -ForegroundColor Yellow
} else {
    Write-Host 'Adresse fixe 192.168.1.175 : OK' -ForegroundColor Green
}
