# push.ps1 - Automatischer Git-Upload fuer CelloCoach
$RepoUrl = @('https:', '', 'github.com', 'tobs0383-dev', 'CelloCoach.git') -join '/'

Set-Location -Path $PSScriptRoot

# 1. Pruefen, ob Git installiert ist
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Host "FEHLER: Git ist nicht installiert oder nicht im PATH!" -ForegroundColor Red
    exit 1
}

# 2. Git-Repo initialisieren, falls noch nicht geschehen
if (-not (Test-Path ".git")) {
    Write-Host "Initialisiere neues Git-Repository..." -ForegroundColor Cyan
    git init
    git branch -M main
}

# 3. Remote 'origin' pruefen / setzen
$currentRemote = git remote get-url origin 2>$null
if (-not $currentRemote) {
    Write-Host "Verknuepfe GitHub-Repository ($RepoUrl)..." -ForegroundColor Cyan
    git remote add origin $RepoUrl
} elseif ($currentRemote -ne $RepoUrl) {
    Write-Host "Aktualisiere Remote-URL auf $RepoUrl..." -ForegroundColor Cyan
    git remote set-url origin $RepoUrl
}

# 4. Status anzeigen & Aenderungen vormerken
git add .
$status = git status --porcelain
if (-not $status) {
    Write-Host "Keine neuen Aenderungen zum Pushen vorhanden." -ForegroundColor Yellow
    exit 0
}

Write-Host "`nFolgende Dateien werden hochgeladen:" -ForegroundColor Green
git status -s

# 5. Commit-Nachricht abfragen (Standardwert mit Zeitstempel bei Enter)
$timestamp = Get-Date -Format "yyyy-MM-dd HH:mm"
$commitMsg = Read-Host "`nCommit-Nachricht eingeben (Enter fuer 'Update $timestamp')"
if ([string]::IsNullOrWhiteSpace($commitMsg)) {
    $commitMsg = "Update $timestamp"
}

# 6. Commit, optionaler Sync & Push
git commit -m "$commitMsg"
Write-Host "Lade auf GitHub hoch..." -ForegroundColor Cyan
git push -u origin main

if ($LASTEXITCODE -ne 0) {
    Write-Host "`nErster Push abgewiesen - versuche Pull mit Rebase..." -ForegroundColor Yellow
    git pull origin main --rebase --allow-unrelated-histories
    git push -u origin main
}

if ($LASTEXITCODE -eq 0) {
    Write-Host "`nErfolgreich auf GitHub gepusht!" -ForegroundColor Green
} else {
    Write-Host "`nFehler beim Push. Bitte GitHub-Anmeldung oder Repository-Rechte pruefen." -ForegroundColor Red
}
