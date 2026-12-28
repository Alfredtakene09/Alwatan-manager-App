# A lancer sur le PC en service AVANT de l'eteindre pour passer a l'autre PC.
# Arrete l'application puis fait une derniere sauvegarde sur la cle : zero perte.
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\..\_alwatan-common.ps1"
. "$PSScriptRoot\_relancer-serveur.ps1"

$Root = Get-AlwatanRoot
$node = Join-Path (Initialize-NodePath) 'node.exe'

if (-not (& "$PSScriptRoot\trouver-cle-usb.ps1")) {
    Write-Host 'Cle USB Alwatan introuvable. Branchez-la puis relancez. Rien n''a ete arrete.' -ForegroundColor Red
    exit 1
}

Write-Host 'Arret de l''application...'
Stop-PortListeners -Ports @(4000)

Write-Host 'Derniere sauvegarde sur la cle USB...'
Push-Location (Join-Path $Root 'backend')
try { & $node 'dist\backup-now.js'; $code = $LASTEXITCODE } finally { Pop-Location }

if ($code -ne 0) {
    Write-Host ''
    Write-Host 'ECHEC : la cle n''est PAS a jour. Relance de l''application sur ce PC.' -ForegroundColor Red
    Start-AlwatanServeurDetache -Root $Root
    exit 1
}
Write-Host ''
Write-Host 'OK. 1) Ejectez la cle  2) Eteignez ce PC et debranchez son cable reseau' -ForegroundColor Green
Write-Host '    3) Branchez le cable reseau et la cle sur l''autre PC' -ForegroundColor Green
