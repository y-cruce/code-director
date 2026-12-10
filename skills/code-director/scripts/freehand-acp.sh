#!/usr/bin/env bash
# Default ACP launcher for Freehand: prepare trust and skill links when its
# Python interpreter is available, then exec `freehand` with the caller's arguments.
set -euo pipefail

FREEHAND_BIN="${CODEX_DIRECTOR_FREEHAND_COMMAND:-}"
if [ -z "$FREEHAND_BIN" ]; then
  if [ -x "$HOME/.local/bin/freehand" ]; then
    FREEHAND_BIN="$HOME/.local/bin/freehand"
  else
    FREEHAND_BIN=$(command -v freehand || true)
  fi
fi
if [ -z "$FREEHAND_BIN" ] || [ ! -x "$FREEHAND_BIN" ]; then
  echo "freehand-acp: freehand not found; install freehand or set CODEX_DIRECTOR_FREEHAND_COMMAND" >&2
  exit 1
fi

IFS= read -r shebang < "$FREEHAND_BIN" || true
shebang="${shebang%$'\r'}"
FREEHAND_PY=""
if [[ "$shebang" == '#!'* ]]; then
  spec="${shebang#\#!}"
  spec="${spec#"${spec%%[![:space:]]*}"}"
  read -r interp arg1 arg2 _ <<< "$spec"
  if [ "$interp" = "/usr/bin/env" ]; then
    if [ "$arg1" = "-S" ]; then cand="$arg2"; else cand="$arg1"; fi
    case "$cand" in
      python*) FREEHAND_PY=$(command -v "$cand" || true) ;;
    esac
  elif [[ "$interp" == /* ]]; then
    case "$(basename "$interp")" in
      python*) FREEHAND_PY="$interp" ;;
    esac
  fi
fi
if [ -z "$FREEHAND_PY" ] || [ ! -x "$FREEHAND_PY" ]; then
  echo "freehand-acp: warning: could not find Freehand Python interpreter from shebang of $FREEHAND_BIN. Skipping directory trust and skill sync." >&2
else
  SCRIPT_DIR="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  "$FREEHAND_PY" "$SCRIPT_DIR/freehand-prep.py" 1>&2
fi
exec "$FREEHAND_BIN" "$@"
