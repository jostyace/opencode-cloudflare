#Requires -Version 5.1
# Cross-platform installer for the OpenCode Cloudflare plugin on Windows.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1
param(
  [string]$ConfigDir,
  [string]$PluginDir,
  [string]$RulesDir,
  [string]$BinDir,
  [switch]$SkipDeps
)

$ErrorActionPreference = "Stop"

$SrcDir = Split-Path -Parent $PSScriptRoot
if (-not $SrcDir) { $SrcDir = (Get-Location).Path }

if (-not $ConfigDir) {
  if ($env:OPENCODE_CONFIG_DIR) { $ConfigDir = $env:OPENCODE_CONFIG_DIR }
  elseif ($env:XDG_CONFIG_HOME) { $ConfigDir = Join-Path $env:XDG_CONFIG_HOME "opencode" }
  else { $ConfigDir = Join-Path $HOME ".config\opencode" }
}
if (-not $PluginDir) {
  if ($env:OPENCODE_CLOUDFLARE_PLUGIN_DIR) { $PluginDir = $env:OPENCODE_CLOUDFLARE_PLUGIN_DIR }
  else { $PluginDir = Join-Path (Join-Path $ConfigDir "plugins") "cloudflare" }
}
if (-not $RulesDir) {
  if ($env:OPENCODE_CLOUDFLARE_RULES_DIR) { $RulesDir = $env:OPENCODE_CLOUDFLARE_RULES_DIR }
  else { $RulesDir = Join-Path $ConfigDir "rules" }
}
if (-not $BinDir) {
  if ($env:OPENCODE_CLOUDFLARE_BIN_DIR) { $BinDir = $env:OPENCODE_CLOUDFLARE_BIN_DIR }
  elseif ($env:PREFIX) { $BinDir = Join-Path $env:PREFIX "bin" }
  else { $BinDir = Join-Path $HOME ".local\bin" }
}

# ---- Prerequisite checks (before touching the installed plugin) ----
$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCommand) {
  Write-Host "opencode-cloudflare: no se encontro node en PATH. Instala Node.js >= 20 y vuelve a ejecutar el instalador." -ForegroundColor Red
  exit 1
}
$nodeVersion = (& node -p "process.versions.node").Trim()
$nodeMajor = 0
[void][int]::TryParse(($nodeVersion -split "\.")[0], [ref]$nodeMajor)
if ($nodeMajor -lt 20) {
  Write-Host "opencode-cloudflare: se requiere Node.js >= 20 (detectado: $nodeVersion)." -ForegroundColor Red
  exit 1
}
if (-not $SkipDeps) {
  $npmCommand = Get-Command npm -ErrorAction SilentlyContinue
  if (-not $npmCommand) {
    Write-Host "opencode-cloudflare: no se encontro npm en PATH. Instala Node.js >= 20 o usa -SkipDeps si ya instalaste las dependencias." -ForegroundColor Red
    exit 1
  }
}

function Copy-PluginFile {
  param([string]$Source, [string]$DestinationDirectory)
  if (-not (Test-Path -LiteralPath $Source)) { return }
  New-Item -ItemType Directory -Force -Path $DestinationDirectory | Out-Null
  $name = Split-Path -Leaf $Source
  $dest = Join-Path $DestinationDirectory $name
  $fullSource = [System.IO.Path]::GetFullPath($Source)
  $fullDest = [System.IO.Path]::GetFullPath($dest)
  if ($fullSource -ne $fullDest) {
    Copy-Item -LiteralPath $Source -Destination $dest -Force
  }
}

Write-Host "Instalando plugin Cloudflare en $PluginDir ..."
New-Item -ItemType Directory -Force -Path (Join-Path $PluginDir "lib") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $PluginDir "vendor") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $PluginDir "tools") | Out-Null
New-Item -ItemType Directory -Force -Path $RulesDir | Out-Null
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

foreach ($file in @("index.ts", "cli.mjs", "package.json", "README.md", "LICENSE", "AGENTS.md")) {
  Copy-PluginFile (Join-Path $SrcDir $file) $PluginDir
}
Get-ChildItem -Path (Join-Path $SrcDir "lib") -Filter "*.mjs" -File | ForEach-Object {
  Copy-PluginFile $_.FullName (Join-Path $PluginDir "lib")
}
Get-ChildItem -Path (Join-Path $SrcDir "vendor") -Filter "*.mjs" -File | ForEach-Object {
  Copy-PluginFile $_.FullName (Join-Path $PluginDir "vendor")
}
Copy-PluginFile (Join-Path (Join-Path $SrcDir "tools") "package.json") (Join-Path $PluginDir "tools")
$lockFile = Join-Path (Join-Path $SrcDir "tools") "package-lock.json"
if (Test-Path -LiteralPath $lockFile) {
  Copy-PluginFile $lockFile (Join-Path $PluginDir "tools")
}
Copy-PluginFile (Join-Path (Join-Path $SrcDir "rules") "cloudflare-AGENTS.md") $RulesDir

if ($SkipDeps) {
  Write-Host "Omitiendo npm (-SkipDeps)."
} else {
  $toolsDir = Join-Path $PluginDir "tools"
  $hasLock = Test-Path -LiteralPath (Join-Path $toolsDir "package-lock.json")
  Push-Location $toolsDir
  try {
    if ($hasLock) {
      Write-Host "Instalando dependencias de tools/ (npm ci --omit=dev) ..."
      & npm ci --omit=dev --no-audit --no-fund --prefer-offline
    } else {
      Write-Host "Instalando dependencias de tools/ (npm install --omit=dev) ..."
      & npm install --omit=dev --no-audit --no-fund
    }
    if ($LASTEXITCODE -ne 0) { throw "npm termino con codigo $LASTEXITCODE" }
  } finally {
    Pop-Location
  }
}

foreach ($wrapper in @("opencode-cloudflare", "opencode-cloudflare.cmd")) {
  Copy-PluginFile (Join-Path (Join-Path $SrcDir "bin") $wrapper) $BinDir
}
$cmdWrapper = Join-Path $BinDir "opencode-cloudflare.cmd"
if (Test-Path -LiteralPath $cmdWrapper) {
  Write-Host "CLI instalado en $cmdWrapper"
}

if (-not (Get-Command opencode -ErrorAction SilentlyContinue)) {
  Write-Warning "AVISO: 'opencode' no esta en PATH; instalalo o abrelo desde su aplicacion y ejecuta 'opencode reload'."
}

$binFull = [System.IO.Path]::GetFullPath($BinDir).TrimEnd('\', '/')
$pathEntries = @()
if ($env:PATH) {
  $pathEntries = $env:PATH -split ';' | ForEach-Object { $_.TrimEnd('\', '/') }
}
if ($pathEntries -notcontains $binFull) {
  Write-Host "Nota: anade $BinDir a tu PATH para usar 'opencode-cloudflare' directamente."
  Write-Host "  [Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path','User') + ';$BinDir', 'User')"
}

Write-Host "[OK] Plugin instalado."
Write-Host "   Plugin: $PluginDir"
Write-Host "   Regla global: $(Join-Path $RulesDir 'cloudflare-AGENTS.md')"
Write-Host "   CLI: $(Join-Path $BinDir 'opencode-cloudflare.cmd')"
Write-Host ""
Write-Host "Siguiente paso:"
Write-Host "  1) Recarga OpenCode: opencode reload"
Write-Host "  2) Conecta OAuth MCP: Conectar/Integraciones -> cloudflare-api -> OAuth"
Write-Host "     y elige 'Full access' en la pantalla oficial de Cloudflare."
Write-Host "  (Respaldo con API Token/Global Key: opencode-cloudflare conectar)"
