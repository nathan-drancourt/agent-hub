# Envoie des discussions Claude Code de ce PC vers Agent Hub, par le réseau local.
#
#   powershell -ExecutionPolicy Bypass -File envoyer-discussions.ps1
#
# Le script liste les discussions, demande lesquelles envoyer, puis envoie la conversation et les fichiers de son
# dossier. Rien ne passe par GitHub. Les clés et jetons reconnus sont remplacés par « [secret retiré] ».
param(
    [string]$Hub = 'https://agent-hub.netbird.selfhosted',
    # Numéros de la liste, par exemple "1,3" ; demandés au clavier s'ils manquent.
    [string]$Choix,
    [string]$Sessions,
    [string]$Projets = (Join-Path $HOME '.claude\projects'),
    # Montre ce qui partirait sans rien envoyer.
    [switch]$Apercu,
    # Écrase sans demander une discussion à laquelle tu as répondu depuis le Hub.
    [switch]$Ecraser
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$utf8 = New-Object Text.UTF8Encoding($false)

$dossiersExclus = 'node_modules', 'dist', 'build', 'out', 'coverage', '__pycache__', 'venv'
$tailleMax = 25MB
$motifSecret = [regex]('sk-ant-[A-Za-z0-9_\-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|AKIA[0-9A-Z]{16}|' +
    'tskey-[A-Za-z0-9\-]{20,}|xox[baprs]-[A-Za-z0-9\-]{10,}|AIza[0-9A-Za-z_\-]{35}|' +
    '-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----')
$texte = '.md', '.txt', '.json', '.csv', '.html', '.js', '.ts', '.tsx', '.jsx', '.css', '.yml', '.yaml', '.toml', '.ini', '.ps1', '.sh', '.py'

function Get-Slug([string]$titre) {
    $plat = $titre.Normalize([Text.NormalizationForm]::FormD) -replace '\p{M}', ''
    $slug = ($plat.ToLowerInvariant() -replace '[^a-z0-9]+', '-').Trim('-')
    if ($slug.Length -gt 60) { $slug = $slug.Substring(0, 60).Trim('-') }
    if (-not $slug) { $slug = 'discussion' }
    $slug
}

# Les discussions de l'application Claude : titre, dossier et fichier de conversation.
function Get-Discussions {
    $racines = if ($Sessions) { @($Sessions) } else {
        @((Join-Path $env:APPDATA 'Claude'), (Join-Path $env:LOCALAPPDATA 'Claude-Data'), (Join-Path $env:LOCALAPPDATA 'Claude'))
    }
    $vues = @{}
    foreach ($racine in $racines | Where-Object { Test-Path $_ }) {
        foreach ($fiche in Get-ChildItem $racine -Recurse -Filter 'local_*.json' -File -ErrorAction SilentlyContinue) {
            try { $j = [IO.File]::ReadAllText($fiche.FullName, $utf8) | ConvertFrom-Json } catch { continue }
            if (-not $j.title -or -not $j.cliSessionId -or $j.isArchived -or $vues[$j.cliSessionId]) { continue }
            $vues[$j.cliSessionId] = $true
            $journal = Get-ChildItem (Join-Path $Projets "*\$($j.cliSessionId).jsonl") -ErrorAction SilentlyContinue |
                Sort-Object Length -Descending | Select-Object -First 1
            if ($journal) {
                [pscustomobject]@{ Titre = $j.title; Dossier = $j.cwd; Session = $j.cliSessionId; Journal = $journal.FullName
                    Date = $journal.LastWriteTime; Mo = [math]::Round($journal.Length / 1MB, 1) }
            }
        }
    }
}

# Fichiers d'un dossier, sans les dépendances, les fichiers cachés ni les clés.
function Get-Fichiers([string]$dossier, [string]$prefixe = '') {
    foreach ($e in Get-ChildItem -LiteralPath $dossier -ErrorAction SilentlyContinue) {
        if ($e.Name.StartsWith('.') -or ($e.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
        if ($e.PSIsContainer) {
            if ($dossiersExclus -notcontains $e.Name) { Get-Fichiers $e.FullName "$prefixe$($e.Name)/" }
        }
        elseif ($e.Length -gt 0 -and $e.Length -le $tailleMax -and $e.Extension -notin '.pem', '.key', '.pfx', '.p12') {
            [pscustomobject]@{ Chemin = $e.FullName; Relatif = "$prefixe$($e.Name)"; Taille = $e.Length; Extension = $e.Extension }
        }
    }
}

# Copie la conversation en retirant les secrets reconnus ; renvoie leur nombre.
function Copy-SansSecrets([string]$source, [string]$cible) {
    $compte = 0
    $lecture = New-Object IO.StreamReader($source, $utf8)
    $ecriture = New-Object IO.StreamWriter($cible, $false, $utf8)
    try {
        while ($null -ne ($ligne = $lecture.ReadLine())) {
            $trouves = $motifSecret.Matches($ligne).Count
            if ($trouves) { $compte += $trouves; $ligne = $motifSecret.Replace($ligne, '[secret retiré]') }
            $ecriture.Write($ligne + "`n")
        }
    }
    finally { $lecture.Dispose(); $ecriture.Dispose() }
    $compte
}

function Get-Erreur($e) {
    try { ($e.ErrorDetails.Message | ConvertFrom-Json).erreur } catch { $e.Exception.Message }
}

function Send-Fichier([string]$url, [string]$chemin) {
    Invoke-RestMethod -Method Put -Uri $url -InFile $chemin -ContentType 'application/octet-stream' -TimeoutSec 900 | Out-Null
}

function Open-Envoi([string]$slug, [string]$titre, [bool]$force) {
    $corps = @{ titre = $titre; ecraser = $force } | ConvertTo-Json -Compress
    Invoke-RestMethod -Method Put -Uri "$Hub/api/discussions/$slug" -Body $utf8.GetBytes($corps) -ContentType 'application/json; charset=utf-8' | Out-Null
}

$liste = @(Get-Discussions | Sort-Object Date -Descending)
if (-not $liste) { Write-Host 'Aucune discussion trouvée.'; exit 1 }
if (-not $Choix) {
    for ($i = 0; $i -lt $liste.Count; $i++) {
        '{0,3}. {1:dd/MM}  {2}  ({3} Mo)' -f ($i + 1), $liste[$i].Date, $liste[$i].Titre, $liste[$i].Mo | Write-Host
    }
    $Choix = Read-Host "`nNuméros à envoyer, séparés par des virgules (Entrée pour annuler)"
}
$numeros = @($Choix -split '[,; ]+' | Where-Object { $_ -match '^\d+$' } | ForEach-Object { [int]$_ } | Where-Object { $_ -ge 1 -and $_ -le $liste.Count })
if (-not $numeros) { Write-Host 'Rien à envoyer.'; exit 0 }

$echecs = 0
foreach ($n in $numeros) {
    $d = $liste[$n - 1]
    $slug = Get-Slug $d.Titre
    Write-Host "`n== $($d.Titre)"

    $fichiers = @()
    $large = -not $d.Dossier -or -not (Test-Path -LiteralPath $d.Dossier) -or
        $d.Dossier.TrimEnd('\') -eq $HOME -or $d.Dossier.TrimEnd('\') -match '^[A-Za-z]:$'
    if ($large) { Write-Host '   Dossier absent ou trop large : la conversation part seule.' }
    else {
        foreach ($f in Get-Fichiers $d.Dossier) {
            if ($texte -contains $f.Extension -and $f.Taille -lt 5MB -and $motifSecret.IsMatch([IO.File]::ReadAllText($f.Chemin))) {
                Write-Host "   Laissé sur le PC, il contient une clé : $($f.Relatif)"
            }
            else { $fichiers += $f }
        }
    }
    $mo = [math]::Round((($fichiers | Measure-Object Taille -Sum).Sum) / 1MB, 1)
    Write-Host "   $($fichiers.Count) fichier(s), $mo Mo, et la conversation de $($d.Mo) Mo"
    if ($Apercu) { continue }

    $copie = [IO.Path]::GetTempFileName()
    try {
        try { Open-Envoi $slug $d.Titre $Ecraser.IsPresent }
        catch {
            $message = Get-Erreur $_
            if ($message -notmatch 'effacerait') { throw }
            if ((Read-Host "   $message. Écraser ? (o/N)") -ne 'o') { Write-Host '   Laissée telle quelle.'; continue }
            Open-Envoi $slug $d.Titre $true
        }
        $i = 0
        foreach ($f in $fichiers) {
            $i++
            if ($i % 50 -eq 0) { Write-Host "   $i / $($fichiers.Count) fichiers" }
            Send-Fichier "$Hub/api/discussions/$slug/files?path=$([uri]::EscapeDataString($f.Relatif))" $f.Chemin
        }
        $secrets = Copy-SansSecrets $d.Journal $copie
        if ($secrets) { Write-Host "   $secrets clé(s) ou jeton(s) retiré(s) de la conversation" }
        Send-Fichier "$Hub/api/discussions/$slug/transcript?session=$($d.Session)" $copie
        Write-Host '   Envoyée.'
    }
    catch { $echecs++; Write-Host "   Échec : $(Get-Erreur $_)" }
    finally { Remove-Item -LiteralPath $copie -Force -ErrorAction SilentlyContinue }
}
if ($echecs) { exit 1 }
