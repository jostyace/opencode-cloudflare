#!/system/bin/sh
# Installs the Cloudflare plugin into the global OpenCode config and CLI wrapper.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SRC_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
HOME_DIR="${HOME:-/data/user/0/com.oc.ide/files}"
PREFIX_DIR="${PREFIX:-$HOME_DIR/usr}"
PLUGIN_DIR="${OPENCODE_CLOUDFLARE_PLUGIN_DIR:-$HOME_DIR/.config/opencode/plugins/cloudflare}"
RULE_DIR="${OPENCODE_CLOUDFLARE_RULES_DIR:-$HOME_DIR/.config/opencode/rules}"
BIN_DIR="${OPENCODE_CLOUDFLARE_BIN_DIR:-$PREFIX_DIR/bin}"
export PATH="$PREFIX_DIR/bin:$HOME_DIR/runtime/bin:$PATH"

if ! command -v node >/dev/null 2>&1; then
  echo "opencode-cloudflare: no se encontró node en PATH ($PATH)" >&2
  exit 1
fi

echo "Instalando plugin Cloudflare en $PLUGIN_DIR..."
mkdir -p "$PLUGIN_DIR/lib" "$PLUGIN_DIR/vendor" "$PLUGIN_DIR/tools" "$RULE_DIR" "$BIN_DIR"
cp "$SRC_DIR/index.ts" "$PLUGIN_DIR/index.ts"
cp "$SRC_DIR/cli.mjs" "$PLUGIN_DIR/cli.mjs"
cp "$SRC_DIR/package.json" "$PLUGIN_DIR/package.json"
cp "$SRC_DIR/lib/"*.mjs "$PLUGIN_DIR/lib/"
cp "$SRC_DIR/vendor/"*.mjs "$PLUGIN_DIR/vendor/"
cp "$SRC_DIR/tools/package.json" "$PLUGIN_DIR/tools/package.json"
cp "$SRC_DIR/rules/cloudflare-AGENTS.md" "$RULE_DIR/cloudflare-AGENTS.md"

if command -v npm >/dev/null 2>&1; then
  (cd "$PLUGIN_DIR/tools" && npm install --no-audit --no-fund --omit=dev)
else
  echo "AVISO: npm no está en PATH; instala las dependencias de $PLUGIN_DIR/tools manualmente." >&2
fi

if [ -f "$SRC_DIR/bin/opencode-cloudflare" ]; then
  cp "$SRC_DIR/bin/opencode-cloudflare" "$BIN_DIR/opencode-cloudflare"
else
  echo "AVISO: no se encontró bin/opencode-cloudflare; no se instaló el CLI." >&2
fi
chmod +x "$BIN_DIR/opencode-cloudflare"

echo "✅ Plugin instalado."
echo "   Siguiente paso: opencode-cloudflare conectar && opencode reload"
