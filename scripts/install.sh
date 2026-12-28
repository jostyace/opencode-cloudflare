#!/bin/sh
# Cross-platform installer for the OpenCode Cloudflare plugin (POSIX sh).
# Works on Linux, macOS, Android (Bionic/OpenCode/Termux) and Git Bash/WSL.
set -eu

usage() {
  cat <<'EOF'
Uso: sh scripts/install.sh [--skip-deps] [--help]

  --skip-deps   No ejecuta npm (útil si ya instalaste tools/node_modules)
  --help        Muestra esta ayuda

Variables opcionales:
  OPENCODE_CONFIG_DIR                 Carpeta de configuración de OpenCode
                                      (por defecto $XDG_CONFIG_HOME/opencode o ~/.config/opencode)
  OPENCODE_CLOUDFLARE_PLUGIN_DIR      Destino del plugin
  OPENCODE_CLOUDFLARE_RULES_DIR       Destino de rules/cloudflare-AGENTS.md
  OPENCODE_CLOUDFLARE_BIN_DIR         Destino del CLI opencode-cloudflare
  OPENCODE_CLOUDFLARE_SKIP_DEPS=1     Equivale a --skip-deps
EOF
}

SKIP_DEPS="${OPENCODE_CLOUDFLARE_SKIP_DEPS:-0}"
for arg in "$@"; do
  case "$arg" in
    --skip-deps) SKIP_DEPS=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "opencode-cloudflare: argumento desconocido: $arg" >&2; usage >&2; exit 2 ;;
  esac
done

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname "$0")" && pwd -P)
SRC_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd -P)

if [ -z "${HOME:-}" ]; then
  echo "opencode-cloudflare: HOME no está definido." >&2
  exit 1
fi
HOME_DIR="$HOME"

if [ -n "${OPENCODE_CONFIG_DIR:-}" ]; then
  CONFIG_DIR="$OPENCODE_CONFIG_DIR"
elif [ -n "${XDG_CONFIG_HOME:-}" ]; then
  CONFIG_DIR="$XDG_CONFIG_HOME/opencode"
else
  CONFIG_DIR="$HOME_DIR/.config/opencode"
fi

PLUGIN_DIR="${OPENCODE_CLOUDFLARE_PLUGIN_DIR:-$CONFIG_DIR/plugins/cloudflare}"
RULE_DIR="${OPENCODE_CLOUDFLARE_RULES_DIR:-$CONFIG_DIR/rules}"

if [ -n "${OPENCODE_CLOUDFLARE_BIN_DIR:-}" ]; then
  BIN_DIR="$OPENCODE_CLOUDFLARE_BIN_DIR"
elif [ -n "${PREFIX:-}" ]; then
  BIN_DIR="$PREFIX/bin"
elif [ -d /system/app ] && [ -x /system/bin/sh ] && [ -z "${TERMUX_VERSION:-}" ]; then
  # OpenCode for Android app sandbox (no PREFIX exported).
  BIN_DIR="$HOME_DIR/usr/bin"
else
  BIN_DIR="$HOME_DIR/.local/bin"
fi

# Make node/npm discoverable when invoked from minimal shells.
if [ -n "${PREFIX:-}" ] && [ -d "$PREFIX/bin" ]; then
  PATH="$PREFIX/bin:$PATH"
fi
if [ -d "$HOME_DIR/.local/bin" ]; then
  PATH="$PATH:$HOME_DIR/.local/bin"
fi
if [ -d "$HOME_DIR/runtime/bin" ]; then
  PATH="$PATH:$HOME_DIR/runtime/bin"
fi
export PATH

# ---- Prerequisite checks (before touching the installed plugin) ----
if ! command -v node >/dev/null 2>&1; then
  echo "opencode-cloudflare: no se encontró node en PATH ($PATH)" >&2
  echo "Instala Node.js >= 20 y vuelve a ejecutar el instalador." >&2
  exit 1
fi

NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)
case "$NODE_MAJOR" in
  ''|*[!0-9]*) NODE_MAJOR=0 ;;
esac
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "opencode-cloudflare: se requiere Node.js >= 20 (detectado: $(node --version 2>/dev/null || echo desconocido))." >&2
  exit 1
fi

if [ "$SKIP_DEPS" != "1" ] && ! command -v npm >/dev/null 2>&1; then
  echo "opencode-cloudflare: no se encontró npm en PATH ($PATH)." >&2
  echo "Instala npm (viene con Node.js) o ejecuta con --skip-deps si ya instalaste las dependencias." >&2
  exit 1
fi

same_dir() {
  [ -d "$1" ] && [ -d "$2" ] || return 1
  [ "$(CDPATH= cd -- "$1" && pwd -P)" = "$(CDPATH= cd -- "$2" && pwd -P)" ]
}

same_file() {
  [ -f "$1" ] && [ -f "$2" ] || return 1
  [ "$(CDPATH= cd -- "$(dirname "$1")" && pwd -P)/$(basename "$1")" = "$(CDPATH= cd -- "$(dirname "$2")" && pwd -P)/$(basename "$2")" ]
}

copy_file() {
  if same_file "$1" "$2"; then return 0; fi
  cp "$1" "$2"
}

echo "Instalando plugin Cloudflare en $PLUGIN_DIR ..."
mkdir -p "$PLUGIN_DIR/lib" "$PLUGIN_DIR/vendor" "$PLUGIN_DIR/tools" "$RULE_DIR" "$BIN_DIR"

copy_file "$SRC_DIR/index.ts" "$PLUGIN_DIR/index.ts"
copy_file "$SRC_DIR/cli.mjs" "$PLUGIN_DIR/cli.mjs"
copy_file "$SRC_DIR/package.json" "$PLUGIN_DIR/package.json"
for f in "$SRC_DIR"/lib/*.mjs; do
  copy_file "$f" "$PLUGIN_DIR/lib/$(basename "$f")"
done
for f in "$SRC_DIR"/vendor/*.mjs; do
  copy_file "$f" "$PLUGIN_DIR/vendor/$(basename "$f")"
done
copy_file "$SRC_DIR/tools/package.json" "$PLUGIN_DIR/tools/package.json"
if [ -f "$SRC_DIR/tools/package-lock.json" ]; then
  copy_file "$SRC_DIR/tools/package-lock.json" "$PLUGIN_DIR/tools/package-lock.json"
fi
if [ -f "$SRC_DIR/README.md" ]; then copy_file "$SRC_DIR/README.md" "$PLUGIN_DIR/README.md"; fi
if [ -f "$SRC_DIR/LICENSE" ]; then copy_file "$SRC_DIR/LICENSE" "$PLUGIN_DIR/LICENSE"; fi
if [ -f "$SRC_DIR/AGENTS.md" ]; then copy_file "$SRC_DIR/AGENTS.md" "$PLUGIN_DIR/AGENTS.md"; fi
copy_file "$SRC_DIR/rules/cloudflare-AGENTS.md" "$RULE_DIR/cloudflare-AGENTS.md"

if [ "$SKIP_DEPS" = "1" ]; then
  echo "Omitiendo npm (--skip-deps)."
elif [ -f "$PLUGIN_DIR/tools/package-lock.json" ]; then
  echo "Instalando dependencias de tools/ (npm ci --omit=dev) ..."
  (cd "$PLUGIN_DIR/tools" && npm ci --omit=dev --no-audit --no-fund --prefer-offline)
else
  echo "Instalando dependencias de tools/ (npm install --omit=dev) ..."
  (cd "$PLUGIN_DIR/tools" && npm install --omit=dev --no-audit --no-fund)
fi

if [ -f "$SRC_DIR/bin/opencode-cloudflare" ]; then
  copy_file "$SRC_DIR/bin/opencode-cloudflare" "$BIN_DIR/opencode-cloudflare"
  chmod +x "$BIN_DIR/opencode-cloudflare" 2>/dev/null || true
else
  echo "AVISO: no se encontró bin/opencode-cloudflare; no se instaló el CLI." >&2
fi

case "$(uname -s 2>/dev/null || true)" in
  MINGW*|MSYS*|CYGWIN*)
    if [ -f "$SRC_DIR/bin/opencode-cloudflare.cmd" ]; then
      copy_file "$SRC_DIR/bin/opencode-cloudflare.cmd" "$BIN_DIR/opencode-cloudflare.cmd"
    fi
    ;;
esac

if ! command -v opencode >/dev/null 2>&1; then
  echo "AVISO: 'opencode' no está en PATH; instálalo o ábrelo desde su aplicación y ejecuta 'opencode reload'." >&2
fi

echo "✅ Plugin instalado."
echo "   Plugin: $PLUGIN_DIR"
echo "   Regla global: $RULE_DIR/cloudflare-AGENTS.md"
echo "   CLI: $BIN_DIR/opencode-cloudflare"
case ":${PATH}:" in
  *":$BIN_DIR:"*) ;;
  *)
    echo "   Nota: añade $BIN_DIR a tu PATH para usar 'opencode-cloudflare' directamente."
    ;;
esac
echo ""
echo "Siguiente paso:"
echo "  1) Recarga OpenCode: opencode reload"
echo "  2) Conecta OAuth MCP: Conectar/Integraciones → cloudflare-api → OAuth"
echo "     y elige «Full access» en la pantalla oficial de Cloudflare."
echo "  (Respaldo con API Token/Global Key: opencode-cloudflare conectar)"
