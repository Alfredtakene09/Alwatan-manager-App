# Relance l'application sans attendre le processus node.
# Ni "| Out-Null" ni "Start-Process -Wait" : tous deux attendraient l'arret du serveur.
function Start-AlwatanServeurDetache {
    param([Parameter(Mandatory = $true)][string]$Root)
    $script = Join-Path $Root 'scripts\lancer-serveur.ps1'
    $proc = Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -PassThru -ArgumentList (
        '-NoProfile -ExecutionPolicy Bypass -File "{0}" -Production -Boot' -f $script)
    [void]$proc.WaitForExit(120000)
}
