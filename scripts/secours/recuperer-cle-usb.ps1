# Recuperation automatique de la sauvegarde presente sur la cle USB.
#
# Le meme script sert sur les deux PC (principal et secours) :
#   - sauvegarde faite par ce PC, ou deja traitee     -> rien
#   - la cle contient TOUT ce que ce PC a, et plus    -> restauration automatique
#   - ce PC a deja tout ce que contient la cle        -> rien
#   - chacun a des saisies que l'autre n'a pas        -> AUCUNE modification, alerte
#
# La comparaison utilise les identifiants du journal d'audit (AuditLog), pas l'heure.
# L'ancienne base est renommee (alwatan_avant_...), jamais ecrasee.
#
#   -Forcer   : restaurer la cle malgre un conflit (l'ancienne base reste conservee)
#   -Ignorer  : garder les donnees de ce PC et ne plus signaler cette sauvegarde
#   -Verifier : affiche la decision sans rien modifier

param(
    [switch]$Forcer,
    [switch]$Ignorer,
    [switch]$Verifier,
    [switch]$SansServeur,   # appele par lancer-serveur.ps1 : ne pas arreter / relancer l'application
    [switch]$Silencieux,    # pas de fenetre ; l'alerte sera affichee par la surveillance
    # Parametres de test
    [string]$CheminCle = '',
    [string]$Base = '',
    [string]$DossierSauvegardes = '',
    [string]$DossierUploads = ''
)

$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\..\_alwatan-common.ps1"
. "$PSScriptRoot\_relancer-serveur.ps1"

$Root = Get-AlwatanRoot
if (-not $DossierSauvegardes) { $DossierSauvegardes = Join-Path $Root 'backups' }
if (-not $DossierUploads) { $DossierUploads = Join-Path $Root 'backend\uploads' }
$stateFile = Join-Path $DossierSauvegardes 'secours-etat.json'
$logDir = Join-Path $Root 'runtime\logs'
$logFile = Join-Path $logDir 'secours.log'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$script:alerte = $null

function Write-Journal {
    param([string]$Message)
    if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Force -Path $logDir | Out-Null }
    $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
    [IO.File]::AppendAllText($logFile, "$line`r`n", $utf8)
    Write-Host $line
}

function Read-Etat {
    $etat = @{ traites = @(); alertes = @() }
    if (Test-Path $stateFile) {
        $json = [IO.File]::ReadAllText($stateFile) | ConvertFrom-Json
        $etat.traites = @($json.traites | Where-Object { $_ })
        $etat.alertes = @($json.alertes | Where-Object { $_ })
    }
    return $etat
}

function Save-Etat {
    param($Etat)
    $json = @{
        traites = @($Etat.traites | Select-Object -Unique -Last 1000)
        alertes = @($Etat.alertes | Select-Object -Unique -Last 1000)
    } | ConvertTo-Json
    [IO.File]::WriteAllText("$stateFile.tmp", $json, $utf8)
    Move-Item "$stateFile.tmp" $stateFile -Force
}

function Get-Connexion {
    $envText = [IO.File]::ReadAllText((Join-Path $Root 'backend\.env'))
    if ($envText -notmatch '(?m)^\s*DATABASE_URL\s*=\s*"?postgresql://([^:]+):([^@]+)@([^:/]+):(\d+)/([^?"\s]+)') {
        throw 'DATABASE_URL introuvable ou invalide dans backend\.env'
    }
    $cnx = @{
        User = [uri]::UnescapeDataString($Matches[1]); Pass = [uri]::UnescapeDataString($Matches[2])
        Host = $Matches[3]; Port = $Matches[4]; Base = $Matches[5]
    }
    if ($Base) { $cnx.Base = $Base }
    if ($cnx.Host -notin @('localhost', '127.0.0.1', '::1')) { throw 'La base doit etre locale a ce PC.' }
    if ($cnx.Base -notmatch '^[a-z0-9_]+$') { throw "Nom de base non gere : $($cnx.Base)" }
    $exe = Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin\psql.exe' -ErrorAction SilentlyContinue |
        Sort-Object { [int]($_.Directory.Parent.Name -replace '\D', '') } -Descending | Select-Object -First 1
    if (-not $exe) { throw 'psql.exe introuvable.' }
    $cnx.Psql = $exe.FullName
    return $cnx
}

function Invoke-Psql {
    param([string]$Database, [string]$Sql, [string]$File)
    $psqlArgs = @('-X', '-q', '-A', '-t', '-w', '-v', 'ON_ERROR_STOP=1',
        '-h', $cnx.Host, '-p', $cnx.Port, '-U', $cnx.User, '-d', $Database)
    $tmp = $null
    if (-not $File) {
        # Passage par fichier : PowerShell 5.1 perd les guillemets dans les arguments.
        $tmp = [IO.Path]::GetTempFileName()
        [IO.File]::WriteAllText($tmp, $Sql, $utf8)
        $File = $tmp
    }
    $old = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $out = & $cnx.Psql @psqlArgs -f $File 2>&1
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $old
        if ($tmp) { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }
    }
    if ($code -ne 0) {
        throw ("psql (code $code) : " + (($out | Select-Object -Last 5 | ForEach-Object { "$_" }) -join ' '))
    }
    return @($out | ForEach-Object { "$_" } | Where-Object { $_ -ne '' })
}

# Saisies reelles : connexions et requetes refusees exclues.
$sqlSaisies = @'
SELECT id || '|' || to_char("createdAt", 'YYYY-MM-DD HH24:MI:SS.MS') FROM "AuditLog"
WHERE action NOT IN ('LOGIN', 'LOGIN_FAILED', 'LOGOUT')
  AND coalesce(metadata->>'success', 'true') <> 'false';
'@

$sqlColonnes = @'
SELECT table_name || '.' || column_name FROM information_schema.columns
WHERE table_schema = 'public' ORDER BY 1;
'@

function Get-Saisies {
    param([string]$Database)
    $map = @{}
    foreach ($row in (Invoke-Psql -Database $Database -Sql $sqlSaisies)) {
        $p = $row.Split('|')
        $map[$p[0]] = $p[1]
    }
    return $map
}

# Nombre de saisies de $A absentes de $B. Le journal est purge apres 2 mois :
# on ignore ce qui est plus vieux que le debut du journal de $B.
function Measure-Absentes {
    param([hashtable]$A, [hashtable]$B)
    if ($B.Count -eq 0) { return $A.Count }
    $debut = ($B.Values | Measure-Object -Minimum).Minimum
    $n = 0
    foreach ($id in $A.Keys) {
        if (-not $B.ContainsKey($id) -and $A[$id] -ge $debut) { $n++ }
    }
    return $n
}

function Test-FinDeFichier {
    param([string]$Path)
    $fs = [IO.File]::OpenRead($Path)
    try {
        $len = [int][Math]::Min(400, $fs.Length)
        [void]$fs.Seek(-$len, [IO.SeekOrigin]::End)
        $buf = New-Object byte[] $len
        [void]$fs.Read($buf, 0, $len)
        return $utf8.GetString($buf).Contains('PostgreSQL database dump complete')
    } finally { $fs.Dispose() }
}

# Sauvegarde la plus recente de la cle venant d'un autre PC et pas encore traitee.
function Find-SauvegardeEtrangere {
    param([string]$Cle, $Etat)
    $dir = Join-Path $Cle 'manifests'
    if (-not (Test-Path $dir)) { return $null }
    $locaux = Join-Path $DossierSauvegardes 'manifests'
    foreach ($f in (Get-ChildItem $dir -Filter 'alwatan-*.json' | Sort-Object Name -Descending)) {
        if ($Etat.traites -contains $f.BaseName) { return $null }
        if (Test-Path (Join-Path $locaux $f.Name)) { return $null }
        try {
            $m = [IO.File]::ReadAllText($f.FullName) | ConvertFrom-Json
            $sql = Join-Path $Cle $m.databaseFile
            if ((Get-Item -LiteralPath $sql).Length -eq $m.sizeBytes.database -and (Test-FinDeFichier $sql)) {
                $zip = $null
                if ($m.uploadsFile) { $zip = Join-Path $Cle $m.uploadsFile }
                return @{ Id = $f.BaseName; Sql = $sql; Zip = $zip }
            }
            Write-Journal "Sauvegarde incomplete ignoree : $($f.BaseName)"
        } catch {
            Write-Journal "Sauvegarde illisible ignoree : $($f.BaseName) ($($_.Exception.Message))"
        }
    }
    return $null
}

# Copie locale du dump sans \restrict / \unrestrict (inconnus des anciens psql).
function Copy-DumpCompatible {
    param([string]$Source, [string]$Destination)
    $reader = New-Object IO.StreamReader($Source, $utf8)
    $writer = New-Object IO.StreamWriter($Destination, $false, $utf8)
    $writer.NewLine = "`n"
    try {
        while ($null -ne ($line = $reader.ReadLine())) {
            if ($line -match '^\\(un)?restrict ') { continue }
            $writer.WriteLine($line)
        }
    } finally { $writer.Dispose(); $reader.Dispose() }
}

function Restore-PiecesJointes {
    param([string]$Zip)
    if (-not $Zip -or -not (Test-Path -LiteralPath $Zip)) { return }
    New-Item -ItemType Directory -Force -Path $DossierUploads | Out-Null
    # Ajout / remplacement seulement : aucune piece jointe locale n'est supprimee.
    Expand-Archive -LiteralPath $Zip -DestinationPath $DossierUploads -Force
}

function Invoke-Recuperation {
    $cle = $CheminCle
    if (-not $cle) { $cle = & "$PSScriptRoot\trouver-cle-usb.ps1" }
    if (-not $cle) { return 'SANS_CLE' }

    $etat = Read-Etat
    $sauvegarde = Find-SauvegardeEtrangere -Cle $cle -Etat $etat
    if (-not $sauvegarde) { return 'A_JOUR' }
    $id = $sauvegarde.Id

    if ($Ignorer) {
        $etat.traites += $id
        Save-Etat $etat
        Write-Journal "$id ignoree sur demande : les donnees de ce PC sont gardees."
        return 'IGNOREE'
    }
    # Conflit deja signale : ne pas refaire la comparaison toutes les 2 minutes.
    if ($etat.alertes -contains $id -and -not $Forcer -and -not $Verifier) { return 'CONFLIT' }

    $stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
    $baseActuelle = $cnx.Base
    $baseNouvelle = "${baseActuelle}_restore_$stamp"
    $baseAncienne = "${baseActuelle}_avant_$stamp"
    $dump = Join-Path $env:TEMP "$baseNouvelle.sql"
    $creee = $false

    try {
        Copy-DumpCompatible -Source $sauvegarde.Sql -Destination $dump
        [void](Invoke-Psql -Database 'postgres' -Sql "CREATE DATABASE $baseNouvelle TEMPLATE template0 ENCODING 'UTF8';")
        $creee = $true
        [void](Invoke-Psql -Database $baseNouvelle -File $dump)

        $distantes = Get-Saisies $baseNouvelle
        $locales = Get-Saisies $baseActuelle
        $seulementCle = Measure-Absentes $distantes $locales
        $seulementIci = Measure-Absentes $locales $distantes
        Write-Journal "$id : $seulementCle saisie(s) seulement sur la cle, $seulementIci seulement sur ce PC."

        $colIci = @(Invoke-Psql -Database $baseActuelle -Sql $sqlColonnes)
        $colCle = @(Invoke-Psql -Database $baseNouvelle -Sql $sqlColonnes)
        $ecart = @(Compare-Object $colIci $colCle)

        if ($Verifier) { return "VERIFICATION cle=$seulementCle ici=$seulementIci ecartColonnes=$($ecart.Count)" }

        if ($distantes.Count -eq 0 -and $locales.Count -gt 0) {
            throw "La sauvegarde $id ne contient aucune saisie : restauration refusee."
        }
        if ($ecart.Count -gt 0) {
            if (-not $Silencieux) { $etat.alertes += $id }
            Save-Etat $etat
            $script:alerte = "La cle USB vient d'une autre version de l'application ($($ecart.Count) colonne(s) differente(s)).`n`nAucune donnee n'a ete modifiee. Installez la meme version d'Alwatan sur les deux PC."
            Write-Journal "$id : versions de base differentes, aucune modification."
            return 'VERSION_DIFFERENTE'
        }
        if ($seulementCle -eq 0 -and -not $Forcer) {
            $etat.traites += $id
            Save-Etat $etat
            Write-Journal "$id : ce PC a deja toutes ces donnees."
            return 'DEJA_PRESENTE'
        }
        if ($seulementIci -gt 0 -and -not $Forcer) {
            if (-not $Silencieux) { $etat.alertes += $id }
            Save-Etat $etat
            $script:alerte = @"
La cle USB et ce PC contiennent chacun des saisies differentes.

 - seulement sur la cle : $seulementCle
 - seulement sur ce PC : $seulementIci

AUCUNE donnee n'a ete modifiee. Voir scripts\secours\LISEZ-MOI.md (partie Conflit) avant de continuer.
"@
            Write-Journal "$id : CONFLIT, aucune modification."
            return 'CONFLIT'
        }

        if (-not $SansServeur) { Stop-PortListeners -Ports @(4000) }
        # Une saisie a pu arriver pendant la comparaison.
        if (-not $Forcer -and (Measure-Absentes (Get-Saisies $baseActuelle) $distantes) -gt 0) {
            Write-Journal "$id : nouvelle saisie pendant la restauration, abandon."
            return 'REPORTEE'
        }

        Restore-PiecesJointes -Zip $sauvegarde.Zip
        # Les deux renommages sont dans une seule transaction : tout ou rien.
        [void](Invoke-Psql -Database 'postgres' -Sql @"
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('$baseActuelle', '$baseNouvelle');
BEGIN;
ALTER DATABASE $baseActuelle RENAME TO $baseAncienne;
ALTER DATABASE $baseNouvelle RENAME TO $baseActuelle;
COMMIT;
"@)
        $creee = $false
        $etat.traites += $id
        Save-Etat $etat
        Write-Journal "$id RESTAUREE. Ancienne base conservee : $baseAncienne"

        # Garder les 3 dernieres anciennes bases creees par ce script.
        $anciennes = @(Invoke-Psql -Database 'postgres' -Sql "SELECT datname FROM pg_database WHERE datname ~ '^${baseActuelle}_avant_[0-9]{8}_[0-9]{6}$' ORDER BY 1 DESC OFFSET 3;")
        foreach ($db in $anciennes) {
            [void](Invoke-Psql -Database 'postgres' -Sql "DROP DATABASE $db;")
            Write-Journal "Ancienne base supprimee : $db"
        }
        return 'RESTAUREE'
    } finally {
        Remove-Item $dump -Force -ErrorAction SilentlyContinue
        if ($creee) {
            try { [void](Invoke-Psql -Database 'postgres' -Sql "DROP DATABASE IF EXISTS $baseNouvelle;") }
            catch { Write-Journal "Base temporaire non supprimee : $baseNouvelle" }
        }
    }
}

$mutex = New-Object Threading.Mutex($false, 'AlwatanSecoursUsb')
$verrou = $false
$resultat = 'ERREUR'
try {
    try { $verrou = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $verrou = $true }
    if (-not $verrou) { exit 0 }

    $cnx = Get-Connexion
    $env:PGPASSWORD = $cnx.Pass
    $env:PGCLIENTENCODING = 'UTF8'
    $resultat = Invoke-Recuperation
} catch {
    Write-Journal "ERREUR : $($_.Exception.Message)"
} finally {
    Remove-Item Env:PGPASSWORD, Env:PGCLIENTENCODING -ErrorAction SilentlyContinue
    # Toujours relancer l'application si elle a ete arretee ci-dessus.
    if ($verrou -and -not $SansServeur -and -not $Verifier -and $resultat -in @('RESTAUREE', 'REPORTEE', 'ERREUR')) {
        if (-not (Test-AlwatanServerListening -Port 4000)) {
            Start-AlwatanServeurDetache -Root $Root
        }
    }
    if ($verrou) { $mutex.ReleaseMutex() }
}

Write-Host "Resultat : $resultat"
if ($script:alerte -and -not $Silencieux) {
    Show-AlwatanMessage -Title 'Alwatan - serveur de secours' -Message $script:alerte -Type Warning
} elseif ($resultat -eq 'RESTAUREE' -and -not $Silencieux) {
    Show-AlwatanTrayTip -Title 'Alwatan - serveur de secours' -Message 'Donnees de la cle USB recuperees.' -Icon Info -DurationMs 5000
}
if ($resultat -eq 'ERREUR') { exit 1 }
exit 0
