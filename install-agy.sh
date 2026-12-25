#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd -P "$(dirname "$0")" && pwd)"
AGY_CONFIG_DIR="${AGY_CONFIG_DIR:-$HOME/.gemini/config}"
PLUGIN_SRC="$HERE/plugins/agy-code-director"
PLUGIN_DEST="$AGY_CONFIG_DIR/plugins/code-director"
SKILLS_DEST="$AGY_CONFIG_DIR/skills"
NODE_BIN="$(command -v node || true)"

if [ -z "$NODE_BIN" ]; then
  echo "INSTALL_FAILED: node not found in PATH" >&2
  exit 1
fi

mkdir -p "$PLUGIN_DEST/scripts" "$SKILLS_DEST"
cp "$PLUGIN_SRC/plugin.json" "$PLUGIN_DEST/plugin.json"
cp "$PLUGIN_SRC/scripts/"*.mjs "$PLUGIN_DEST/scripts/"
chmod +x "$PLUGIN_DEST/scripts/"*.mjs

"$NODE_BIN" - "$PLUGIN_SRC/hooks.json" "$PLUGIN_DEST/hooks.json" "$NODE_BIN" <<'NODE'
const fs = require("node:fs");
const [srcFile, outFile, nodeBin] = process.argv.slice(2);
const quotedNode = `'${nodeBin.replace(/'/g, "'\\''")}'`;
const raw = fs.readFileSync(srcFile, "utf8");
const rendered = raw.replace(/\bexec node\b/g, `exec ${quotedNode}`);
fs.writeFileSync(outFile, rendered, "utf8");
NODE

DISPATCH_PATH="$HERE/skills/code-director/scripts/dispatch.sh"
SIBLING_COMPANION="$(cd -P "$HERE/.." && pwd)/codex-plugin-cc/plugins/codex/scripts/codex-companion.mjs"
COMPANION_PATH="${CODEX_COMPANION:-}"
if [ -z "$COMPANION_PATH" ] && [ -f "$SIBLING_COMPANION" ]; then
  COMPANION_PATH="$SIBLING_COMPANION"
fi

"$NODE_BIN" - "$PLUGIN_DEST/mcp_config.json" "$NODE_BIN" "$PLUGIN_DEST/scripts/mcp-server.mjs" "$DISPATCH_PATH" "$COMPANION_PATH" <<'NODE'
const fs = require("node:fs");
const [outFile, nodeBin, serverPath, dispatchPath, companionPath] = process.argv.slice(2);
const env = { CODE_DIRECTOR_DISPATCH: dispatchPath };
if (companionPath) env.CODEX_COMPANION = companionPath;
const cfg = {
  mcpServers: {
    "code-director": {
      command: nodeBin,
      args: [serverPath],
      env,
    },
  },
};
fs.writeFileSync(outFile, `${JSON.stringify(cfg, null, 2)}\n`, "utf8");
NODE

echo "Installed plugin: $PLUGIN_DEST"

SOURCE="$HERE/skills/code-director"
TARGET="$SKILLS_DEST/code-director"
if [ -L "$TARGET" ] && [ "$(cd "$TARGET" 2>/dev/null && pwd -P)" = "$(cd "$SOURCE" && pwd -P)" ]; then
  echo "Already installed: $TARGET -> $SOURCE"
elif [ -e "$TARGET" ] || [ -L "$TARGET" ]; then
  echo "INSTALL_CONFLICT: $TARGET already exists; preserve it before installing" >&2
  exit 1
else
  ln -s "$SOURCE" "$TARGET"
  echo "Installed skill: $TARGET -> $SOURCE"
fi

# Remove deprecated agy-director link and conflicting codex-executor entries
# from agy's own skill dirs (leave ~/.agents/skills/codex-executor for external executors).
for obsolete in \
  "$SKILLS_DEST/agy-director" \
  "$SKILLS_DEST/codex-executor" \
  "$HOME/.gemini/antigravity-cli/skills/codex-executor" \
  "$HOME/.gemini/skills/codex-executor"; do
  if [ -L "$obsolete" ] || [ -e "$obsolete" ]; then
    rm -rf "$obsolete"
    echo "Removed conflicting skill: $obsolete"
  fi
done

echo "Run 'agy plugin list' and open a new agy session to load code-director."
