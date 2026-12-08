#!/usr/bin/env bash
# Default ACP launcher for Freehand: trust the task cwd via Freehand's own
# session.set_trust (so AGENTS.md and project skills load in fresh worktrees),
# then exec `freehand` with the caller's arguments.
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
  echo "freehand-acp: could not find Freehand Python interpreter from shebang of $FREEHAND_BIN" >&2
  exit 1
fi

"$FREEHAND_PY" -c 'from pathlib import Path; from freehand import session; p = Path.cwd(); session.trust(p) is None and session.set_trust(p, True)' 1>&2
exec "$FREEHAND_BIN" "$@"
