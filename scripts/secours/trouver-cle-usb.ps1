# Affiche le dossier de sauvegarde Alwatan present sur une cle / un disque USB.
# N'affiche rien si aucune cle Alwatan n'est branchee.
# Seule une cle contenant deja le dossier est acceptee : jamais une cle quelconque.
$ErrorActionPreference = 'SilentlyContinue'
$folder = 'Sauvegarde auto App alwatan'

$letters = @()
$letters += Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=2' | ForEach-Object { $_.DeviceID.Substring(0, 1) }
# Les disques USB externes sont vus comme "fixes" : on passe par le type de bus.
$letters += Get-Disk | Where-Object { $_.BusType -eq 'USB' } | Get-Partition |
    Where-Object { $_.DriveLetter } | ForEach-Object { [string]$_.DriveLetter }

foreach ($letter in ($letters | Select-Object -Unique)) {
    $path = "${letter}:\$folder"
    if (Test-Path -LiteralPath $path) {
        Write-Output $path
        break
    }
}
exit 0
