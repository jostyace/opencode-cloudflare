@echo off
setlocal
if not defined OPENCODE_CLOUDFLARE_PLUGIN_DIR (
  if defined OPENCODE_CONFIG_DIR (
    set "OPENCODE_CLOUDFLARE_PLUGIN_DIR=%OPENCODE_CONFIG_DIR%\plugins\cloudflare"
  ) else if defined XDG_CONFIG_HOME (
    set "OPENCODE_CLOUDFLARE_PLUGIN_DIR=%XDG_CONFIG_HOME%\opencode\plugins\cloudflare"
  ) else (
    set "OPENCODE_CLOUDFLARE_PLUGIN_DIR=%USERPROFILE%\.config\opencode\plugins\cloudflare"
  )
)
where node >nul 2>nul
if errorlevel 1 (
  echo opencode-cloudflare: no se encontro node en PATH. 1>&2
  exit /b 127
)
node "%OPENCODE_CLOUDFLARE_PLUGIN_DIR%\cli.mjs" %*
exit /b %ERRORLEVEL%
