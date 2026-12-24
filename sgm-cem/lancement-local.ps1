param([Parameter(Mandatory)][ValidateSet('start','stop')][string]$Action)
$ErrorActionPreference = 'Stop'

$stateDir = Join-Path $env:LOCALAPPDATA 'sgm-cem-freestock'
$appsRoot = $PSScriptRoot
$node = 'C:/Users/devne/AppData/Local/npm-cache/_npx/3011d05e3ab8740c/node_modules/node/bin/node.exe'
$distro = 'sgm-cem-freestock'
$tunnelPort = 55434

New-Item -ItemType Directory -Path $stateDir -Force | Out-Null

function Invoke-LocalLinux {
    param([string[]]$Command)
    & wsl.exe -d $distro -u root -- env LC_ALL=C @Command
    if ($LASTEXITCODE -ne 0) { throw "Échec WSL : $($Command[0])" }
}

function Stop-ManagedProcess {
    param([string]$Name)
    $pidPath = Join-Path $stateDir "$Name.pid"
    if (-not (Test-Path -LiteralPath $pidPath)) { return }
    $record = Get-Content -LiteralPath $pidPath -Raw | ConvertFrom-Json
    $process = Get-Process -Id $record.Id -ErrorAction SilentlyContinue
    if ($process -and $process.StartTime.ToFileTimeUtc() -eq $record.Start) {
        Stop-Process -Id $process.Id
        $process.WaitForExit()
    }
    Remove-Item -LiteralPath $pidPath -Force
}

function Start-ManagedProcess {
    param([string]$Name, [string]$FilePath, [string[]]$Arguments, [string]$Directory)
    $pidPath = Join-Path $stateDir "$Name.pid"
    if (Test-Path -LiteralPath $pidPath) {
        $record = Get-Content -LiteralPath $pidPath -Raw | ConvertFrom-Json
        $existing = Get-Process -Id $record.Id -ErrorAction SilentlyContinue
        if ($existing -and $existing.StartTime.ToFileTimeUtc() -eq $record.Start) { return }
    }
    $process = Start-Process -FilePath $FilePath -ArgumentList $Arguments -WorkingDirectory $Directory `
        -WindowStyle Hidden -RedirectStandardOutput (Join-Path $stateDir "$Name.out.log") `
        -RedirectStandardError (Join-Path $stateDir "$Name.err.log") -PassThru
    @{ Id = $process.Id; Start = $process.StartTime.ToFileTimeUtc() } |
        ConvertTo-Json -Compress | Set-Content -LiteralPath $pidPath
}

function Test-Tunnel {
    return (Test-NetConnection -ComputerName 127.0.0.1 -Port $tunnelPort -InformationLevel Quiet -WarningAction SilentlyContinue)
}

if ($Action -eq 'stop') {
    Stop-ManagedProcess 'web'
    Stop-ManagedProcess 'api'
    Stop-ManagedProcess 'ssh-tunnel'
    Invoke-LocalLinux @('sh','-lc','if redis-cli -p 56379 ping 2>/dev/null | grep -qx PONG; then redis-cli -p 56379 shutdown; fi')
    Write-Output 'Application locale arrêtée. PostgreSQL local reste arrêté.'
    return
}

if (-not (Test-Path -LiteralPath $node)) { throw "Node.js local introuvable : $node" }
if (-not (Test-Path -LiteralPath (Join-Path $appsRoot 'apps/api/dist/index.js'))) { throw 'Build API absent : sgm-cem/apps/api/dist/index.js' }
if (-not (Test-Path -LiteralPath (Join-Path $appsRoot 'apps/web/.next/BUILD_ID'))) { throw 'Build web absent : sgm-cem/apps/web/.next/BUILD_ID' }

if (-not (Test-Tunnel)) {
    Start-ManagedProcess 'ssh-tunnel' 'ssh.exe' @(
        '-N', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30',
        '-o', 'ServerAliveCountMax=3', '-L', "127.0.0.1:${tunnelPort}:127.0.0.1:5433", 'sgm-cem'
    ) $PSScriptRoot
    $ready = $false
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        Start-Sleep -Milliseconds 500
        if (Test-Tunnel) { $ready = $true; break }
    }
    if (-not $ready) { Stop-ManagedProcess 'ssh-tunnel'; throw 'Tunnel SSH vers PostgreSQL indisponible.' }
}

# Le mot de passe est récupéré depuis le conteneur PostgreSQL via SSH et reste en mémoire.
# Il n'est écrit ni dans le dépôt, ni dans un fichier local, ni dans les journaux.
$remotePassword = (& ssh.exe sgm-cem 'sudo docker exec sgm-cem-postgres-1 printenv POSTGRES_PASSWORD')
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace(($remotePassword -join ''))) {
    throw 'Impossible de récupérer les paramètres de connexion PostgreSQL sur le VPS.'
}
$encodedPassword = [uri]::EscapeDataString(($remotePassword -join '').Trim())
$env:DATABASE_URL = "postgresql://postgres:${encodedPassword}@127.0.0.1:${tunnelPort}/sgm_cem"
$env:REDIS_URL = 'redis://127.0.0.1:56379'
$env:PORT = '3301'
$env:APP_URL = 'http://localhost:3300'
$env:API_URL = 'http://localhost:3301'
$env:API_HOST = '127.0.0.1'
$env:NODE_ENV = 'development'

Push-Location (Join-Path $appsRoot 'apps/api')
try {
    & $node -e 'const {Client}=require("pg");(async()=>{const c=new Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:5000});await c.connect();await c.query("SELECT 1");await c.end()})().catch(e=>{console.error("PostgreSQL distant indisponible",e.code||"connection error");process.exit(1)})'
    if ($LASTEXITCODE -ne 0) { throw 'Le tunnel SSH ne permet pas de joindre PostgreSQL en ligne.' }
} finally { Pop-Location }

Invoke-LocalLinux @('sh','-lc','redis-cli -p 56379 ping 2>/dev/null | grep -qx PONG || runuser -u redis -- redis-server /etc/redis/sgm-cem-freestock.conf')
Start-ManagedProcess 'api' $node @('--env-file=.env','dist/index.js') (Join-Path $appsRoot 'apps/api')
$apiReady = $false
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    try {
        $response = Invoke-WebRequest -Uri 'http://127.0.0.1:3301/api/health' -UseBasicParsing -TimeoutSec 2
        if ($response.StatusCode -eq 200) { $apiReady = $true; break }
    } catch { Start-Sleep -Seconds 1 }
}
if (-not $apiReady) { Stop-ManagedProcess 'api'; throw "L'API locale ne répond pas après son démarrage." }

# La variable DATABASE_URL de l'API n'est pas transmise à Next.js.
Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
$env:NODE_ENV = 'production'
Start-ManagedProcess 'web' $node @('node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p','3300') (Join-Path $appsRoot 'apps/web')
$webReady = $false
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    try {
        $response = Invoke-WebRequest -Uri 'http://127.0.0.1:3300/' -UseBasicParsing -TimeoutSec 2
        if ($response.StatusCode -lt 500) { $webReady = $true; break }
    } catch { Start-Sleep -Seconds 1 }
}
if (-not $webReady) { Stop-ManagedProcess 'web'; throw "L'interface web locale ne répond pas après son démarrage." }
Remove-Item Env:REDIS_URL,Env:PORT,Env:APP_URL,Env:API_URL,Env:API_HOST,Env:NODE_ENV -ErrorAction SilentlyContinue

Write-Output 'Application locale démarrée avec PostgreSQL de production via tunnel SSH privé.'
Write-Output 'Interface : http://localhost:3300'
Write-Output 'API : http://localhost:3301/api/health'
