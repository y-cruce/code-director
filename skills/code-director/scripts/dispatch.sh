#!/usr/bin/env bash
# Shell side of Codex dispatching, called by the director (Claude main thread) from Bash:
#   dispatch.sh dispatch [input-file]  read the brief from the file or stdin, start Codex, return at once with
#                                          STATUS: started / JOB / NAME / THREAD (launch + collect in one call)
#   dispatch.sh follow <job-id> --cwd <repo> [--after <cursor>] [--max-seconds <n>] [--until done]
#                                          block and print the job's event stream until something the director must act on
#                                          (DONE/FAILED/QUESTION/QUESTION_PENDING/NOTIFIED/TIMEOUT)
#   dispatch.sh events --cwd <repo>    stream job events (one line each) for SDK/headless consumers; needs a plugin with `events`
#   dispatch.sh message <job-id> <prompt-file> [--cwd <repo>] [--interrupt|--queue]
#                                          forward a correction; print MESSAGED (with queued=<job> for --queue) or MESSAGE_FAILED
#                                          no flag = steer the running turn when supported; --queue = deliver as the
#                                          next turn once this one ends; --interrupt = cancel this turn and run it now
#   dispatch.sh answer <job-id> <request-id> <answers-file> [--cwd <repo>]
#                                          deliver answers to a structured question
#   dispatch.sh compact (<job-id> | --thread <thread-id>) [--cwd <repo>]
#                                          manually compact an idle Codex thread's context; print COMPACTED or COMPACT_FAILED
#   dispatch.sh companion              print the selected codex-companion.mjs path
#   dispatch.sh worktree <source-repo> <new-directory> <new-branch>
#                                          register an independent worktree and clone tracked files where supported (default cap: 30 linked worktrees per repo)
#   dispatch.sh worktree remove <source-repo> <worktree>
#                                          remove after checking files, unreachable parent commits, and submodule commits
#   dispatch.sh pane [list|refresh|forget <n|name|task id>]
#                                          ask this session's tasks pane for its rows (pane vs disk status), make it
#                                          rebuild from disk, or hide one row; job files are never touched
# Building blocks of dispatch, also usable on their own:
#   dispatch.sh launch <input-file>    parse the header lines, start Codex, print WORK=... JOB=... STARTED
#   dispatch.sh collect <WORK>         print the STATUS / JOB / NAME / THREAD lines
#
# Input file format: `KEY: value` header lines, a blank line, then the brief body.
# Headers: NAME (required task name), MODE (investigate|implement|review|adversarial-review|continue|fork), EFFORT, MODEL, BASE, COMMIT (Freehand reviews), WRITE, THREAD,
# SIBLINGS, CWD, WORKSPACE_ROOTS (JSON array of extra workspace root paths for cross-repo Codex task modes), SANDBOX (full = no sandbox, the default for every task; network = workspace-write plus network
# access; default = the plugin's own read-only / workspace-write choice),
# EXECUTOR (codex | dsh | antigravity | agy | cca | freehand | acp) with EXECUTOR_COMMAND, EXECUTOR_ARGS (JSON array), EXECUTOR_MODE, EXECUTOR_PERMISSIONS, EXECUTOR_EFFORT and MODEL for a
# non-Codex agent. SWARM (yes) runs an agy /swarm coordinator for new investigate or implement tasks on antigravity/agy only. Without the header the default is $CODEX_DIRECTOR_EXECUTOR, else codex.
set -uo pipefail

select_companion() {
  if [ -n "${CODEX_COMPANION:-}" ]; then printf '%s\n' "$CODEX_COMPANION"; return; fi
  local cc="" f marker files
  files=$(ls ~/.claude/plugins/cache/*/codex/*/scripts/codex-companion.mjs 2>/dev/null | sort -rV)
  # The newest version with the newest subcommand wins. Checking newest first
  # stops at one grep when the latest plugin is installed: the pane starts with
  # `dispatch.sh companion` under a short timeout, and a grep per cached version
  # per subcommand overran it on a busy machine.
  for marker in 'case "compact":' '"workspace-root"' '"fork-thread"' 'case "observe":' 'case "events":' 'case "message":' '"thread"'; do
    for f in $files; do grep -q "$marker" "$f" && { cc="$f"; break 2; }; done
  done
  cc="${cc:-$(printf '%s\n' "$files" | head -1)}"
  if [ -z "$cc" ]; then
    echo "COMPANION_NOT_FOUND: no codex-companion.mjs under ~/.claude/plugins/cache; install the Codex plugin or set CODEX_COMPANION" >&2
    return 1
  fi
  printf '%s\n' "$cc"
}

# Reads $1 (the input file). Sets the header variables and writes the body to $WORK/brief.md.
parse_input() {
  local line key val in_header=1
  NAME=""; MODE=""; EFFORT=""; MODEL=""; BASE=""; COMMIT=""; WRITE=""; THREAD=""; SIBLINGS=""; CWD=""; WORKSPACE_ROOTS=""; SANDBOX=""; EXECUTOR=""; EXECUTOR_MODE=""; EXECUTOR_PERMISSIONS=""; EXECUTOR_EFFORT=""; EXECUTOR_COMMAND=""; EXECUTOR_ARGS=""; SWARM=""
  : > "$WORK/brief.md"
  while IFS= read -r line || [ -n "$line" ]; do
    if [ "$in_header" = 1 ]; then
      if [ -z "$line" ]; then in_header=0; continue; fi
      case "$line" in
        NAME:*|MODE:*|EFFORT:*|MODEL:*|BASE:*|COMMIT:*|WRITE:*|THREAD:*|SIBLINGS:*|CWD:*|WORKSPACE_ROOTS:*|SANDBOX:*|EXECUTOR:*|EXECUTOR_MODE:*|EXECUTOR_PERMISSIONS:*|EXECUTOR_EFFORT:*|EXECUTOR_COMMAND:*|EXECUTOR_ARGS:*|SWARM:*)
          key=${line%%:*}; val=${line#*:}; val=${val#"${val%%[![:space:]]*}"}
          printf -v "$key" '%s' "$val" ;;
        *) in_header=0; printf '%s\n' "$line" >> "$WORK/brief.md" ;;
      esac
    else
      printf '%s\n' "$line" >> "$WORK/brief.md"
    fi
  done < "$1"
  CWD="${CWD:-$PWD}"
}

executor_skill_note() {
  cat <<'EOF'

## Executor skill
EOF
  python3 - "$(cd -P "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/codex-executor/SKILL.md" "${EXECUTOR:-codex}" <<'PY'
import json, os, pathlib, sys
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if sys.argv[2] == "codex":
    print("Use the $codex-executor skill: it holds the working rules, the shared context tool, and what your reply must end with.")
else:
    print("Read `" + sys.argv[1] + "` and follow it: it holds the working rules, the shared context tool, and what your reply must end with.")
start = None
memory = None
try:
    transcript = pathlib.Path(os.environ.get("CODEX_COMPANION_TRANSCRIPT_PATH", ""))
    if not transcript.is_file():
        session = os.environ.get("CODEX_COMPANION_SESSION_ID", "")
        config = pathlib.Path(os.environ.get("CLAUDE_CONFIG_DIR", pathlib.Path.home() / ".claude"))
        matches = sorted((config / "projects").glob("*/" + session + ".jsonl")) if session and pathlib.Path(session).name == session else []
        transcript = matches[0] if len(matches) == 1 else None
    if transcript:
        with transcript.open(encoding="utf-8", errors="replace") as f:
            for line in f:
                try:
                    record = json.loads(line)
                except (ValueError, RecursionError):
                    continue
                value = record.get("cwd") if isinstance(record, dict) else None
                if isinstance(value, str) and value.strip():
                    start = value
                    break
    if start:
        index = transcript.parent / "memory" / "MEMORY.md"
        if index.is_file():
            memory = index
except Exception:
    # Optional startup metadata must not break the note.
    start = None
    memory = None
if start:
    print("Main agent startup directory (for `rules --from`): `" + start + "`.")
    if memory:
        print("Memory index (for `rules --memory`, read-only): `" + str(memory) + "`.")
PY
}

# The note prepended to investigate/implement briefs so Codex knows who started it.
director_note() {
  cat <<'EOF'
## Who you are working with
You were started by an automated director agent (Claude Code), not by a human. The director wrote the brief below and reads your final message; no human is watching this thread.
EOF
  # request_user_input and notify_director are Codex tools; another executor has
  # neither, and naming them would send it looking for tools it does not have.
  if [ -z "$EXECUTOR" ] || [ "$EXECUTOR" = codex ]; then
    cat <<'EOF'
- When you need a decision, missing information, or authorization, call request_user_input. The director answers it from the question alone, without your trace: write the question as a short paragraph with where you are, what you found (file:line), why it blocks you, and what you will do meanwhile, and give each option its consequence, recommended first. The tool's "single sentence" hint does not apply here.
EOF
  elif [ "$EXECUTOR" = dsh ]; then
    if grep -q 'ask-director' "$CC"; then
      cat <<'EOF'
- For a director question, run node "$CODEX_ACP_COMPANION_PATH" ask-director --question "question" --options '["First option","Second option"]' to wait for the director. Set bash timeoutMs:600000 (default 120000 ms, usual cap 600000 ms). If promoted to a background job, collect that same job with job_output. The answer is printed to stdout; cancellation or the 10-minute deadline exits nonzero. A shell without job promotion may kill it first: report that and check the pending question, never infer an answer or retry it.
EOF
    else
      cat <<'EOF'
- This dsh profile has no question tool. When a decision or missing fact blocks the task, put the question, evidence and options in your final reply and stop. The director answers by continuing this thread.
EOF
    fi
  else
    cat <<'EOF'
- When you need a decision, missing information, or authorization, ask for it however this agent asks the user. The director answers it from the question alone, without your trace: say where you are, what you found (file:line), why it blocks you, the options with their consequences (recommended first), and what you will do meanwhile.
EOF
  fi
  if { [ -z "$EXECUTOR" ] || [ "$EXECUTOR" = codex ]; } && grep -rq 'notify_director' "$(dirname "$CC")"; then
    cat <<'EOF'
- notify_director(message) sends a one-line note to the director without stopping your work. Use it only when the director must act while you keep working (a blocker it has to clear, a decision or scope change it must approve, a finding that makes the brief wrong), or when another running task needs something you learned and the director has to relay it. Never send progress, finished steps, or findings that only feed your final answer; the director runs many tasks and every note costs its context. The director does not reply through this tool.
EOF
  elif [ "$EXECUTOR" != codex ] && grep -q 'notify-director' "$CC"; then
    cat <<'EOF'
- To notify the director while continuing work, run: node "$CODEX_ACP_COMPANION_PATH" notify-director "message". Use this only for a blocker or decision the director must act on now, or a finding another running task needs. Do not send progress or findings that belong in your final reply. Messages must be nonempty and at most 400 characters. This command does not return a director answer.
EOF
  fi
  local workspace_scope="the assigned CWD"
  [ -n "$WORKSPACE_ROOTS" ] && workspace_scope="the assigned CWD and the additional workspace roots (${WORKSPACE_ROOTS})"
  cat <<EOF
- Other tasks started by the same director may be running in this workspace. Do not coordinate with them yourself; tell the director what they need to know (through notify_director while they may still need it, otherwise in your final message).
- Work only in ${workspace_scope}. The director owns worktree creation and cleanup. APFS clones have independent files but may retain symlinks or absolute paths into another checkout: check those before builds, keep build outputs local, and reuse shared immutable dependency caches instead of duplicating them (Maven: use ~/.m2/repository directly, never copy or clone ~/.m2, and never point -Dmaven.repo.local elsewhere; Go: share global GOMODCACHE and GOCACHE; Node: prefer pnpm; never hard-link or symlink shared writable outputs). Do not copy a worktree's .git file or delete another task's directory. Submodules have independent Git state at the parent's pinned commits; commit submodule edits before updating the parent gitlink, and report any submodule commits that must be preserved before cleanup. Report the branch, commit and any remaining files the director must preserve when you finish.
EOF
  if [ "${1:-}" != review ]; then executor_skill_note; fi
  cat <<EOF

Other tasks currently running: ${SIBLINGS:-none known}

---- Brief ----
EOF
}

# Trailing note for agy /swarm runs: /swarm must stay at byte 0 of the prompt so
# agy expands the native swarm skill instead of falling back to ad-hoc tool calls.
swarm_director_note() {
  cat <<EOF

---- Director note ----
## Who you are working with
You were started by an automated director agent (Claude Code), not by a human. This task explicitly uses /swarm mode: act as the swarm coordinator, split the work across workers, and serve as the single interface back to the director (follow codex-executor's rules for evidence, shared context, and delivery).
- When you need a decision, missing information, or authorization, consolidate it at the coordinator and ask through this agent's native question tool (do not let workers ask the user directly). Include where you are, what you found (file:line), why it blocks you, the options with their consequences (recommended first), and what you will do meanwhile.
EOF
  if grep -q 'notify-director' "$CC"; then
    cat <<'EOF'
- To notify the director while continuing work, run: node "$CODEX_ACP_COMPANION_PATH" notify-director "message". Use this for: (1) a blocker or decision the director must act on now, or a finding another running task needs; (2) explicit milestones requested in the brief, or a major swarm event the director should know (such as a worker switching models on quota exhaustion, or a fix loop on failing checks not converging after 2 rounds). Do not send routine step-by-step progress or per-post board chatter. Messages must be nonempty and at most 400 characters.
EOF
  fi
  cat <<EOF
- Headless ACP swarm rules:
  - Do not add a narrator (no Swarm UI pane exists here; save the quota). Keep a monitor to catch stalls.
  - Primary working directory is \`${CWD}\`. Workers inherit multiple workspace roots and do not see your appended system prompt, so include the absolute path \`${CWD}\` in every worker brief and tell workers to work in that directory.
  - Always use the default \`workspace: "inherit"\` when adding workers (multi-root ACP sessions include non-Git skill directories, which makes \`workspace: "share"\` and \`"branch"\` fail). Isolate parallel writers by giving each worker disjoint files or directories, and run the acceptance checks in \`${CWD}\` before finishing. Do not push to a remote unless the brief explicitly authorizes it.
  - Do not add reviewer or verifier members and do not run author-verifier review rounds: once you deliver, the director has Codex review your commits. Run only executable checks (build, tests or asset validation, real runs, CI gates), and list the commits per work package in your final reply.
  - Other tasks started by the same director may be running in this workspace; do not coordinate with them yourself or delete directories outside \`${CWD}\`.
  - Before your final reply, post \`[done] <summary>\` on the board so the monitor goes dormant. Omit \`open_board\` links, and end your final reply with the delivery evidence required by codex-executor.
EOF
  executor_skill_note
  cat <<EOF

Other tasks currently running: ${SIBLINGS:-none known}
EOF
}

write_task_prompt() {
  if [ "$SWARM" = yes ]; then
    python3 - "$WORK/brief.md" <<'PY' > "$WORK/prompt.md"
import re, sys
text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
body = re.sub(r"^\s*/swarm(?:\s+|$)", "", text, count=1)
sys.stdout.write("/swarm " + body)
if not body.endswith("\n"):
    sys.stdout.write("\n")
PY
    swarm_director_note >> "$WORK/prompt.md"
  else
    { director_note; cat "$WORK/brief.md"; } > "$WORK/prompt.md"
  fi
}

write_freehand_review_prompt() {
  local review_mode="$1" target="working tree" base_sha head_sha merge_base commit_sha review_skill
  if [ -n "$BASE" ] && [ -n "$COMMIT" ]; then
    echo "CODEX_FAILED: choose either BASE or COMMIT for a Freehand review"; return 1
  fi
  if ! git -C "$CWD" rev-parse --show-toplevel >/dev/null 2>&1; then
    echo "CODEX_FAILED: Freehand review requires a Git working tree"; return 1
  fi
  if [ -n "$BASE" ]; then
    if ! base_sha=$(git -C "$CWD" rev-parse --verify --end-of-options "${BASE}^{commit}" 2>/dev/null) ||
       ! head_sha=$(git -C "$CWD" rev-parse --verify HEAD 2>/dev/null) ||
       ! merge_base=$(git -C "$CWD" merge-base "$base_sha" "$head_sha"); then
      echo "CODEX_FAILED: cannot resolve a merge base between HEAD and BASE: $BASE"; return 1
    fi
    target="branch against $BASE (merge-base $merge_base, head $head_sha)"
  elif [ -n "$COMMIT" ]; then
    if ! commit_sha=$(git -C "$CWD" rev-parse --verify --end-of-options "${COMMIT}^{commit}" 2>/dev/null); then
      echo "CODEX_FAILED: cannot resolve COMMIT: $COMMIT"; return 1
    fi
    target="commit $commit_sha"
  fi
  review_skill="$(cd -P "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/code-review/SKILL.md"
  {
    director_note review
    printf 'Mode: %s\nTarget: %s\n\n' "$review_mode" "$target"
    cat "$review_skill" || return 1
    if [ "$review_mode" = adversarial-review ]; then
      printf '\n## Director focus\n\n'
      cat "$WORK/brief.md" || return 1
    fi
  } > "$WORK/prompt.md"
}

do_launch() {
  local input="$1"
  # Every launch gets its own work directory: several dispatch files may sit in one
  # folder and be launched at the same time, so nothing is written next to the input.
  WORK=$(mktemp -d "${TMPDIR:-/tmp}/dispatch.sh.XXXXXX")
  cp "$input" "$WORK/input.md"
  parse_input "$WORK/input.md"
  if [ -z "$NAME" ]; then
    echo 'NAME_REQUIRED: add a NAME: header with a few words that say what this task does (for example "worker answer subcommand")'; exit 1
  fi
  NAME=$(python3 -c 'import sys; print(sys.argv[1][:80])' "$NAME")
  # Codex probes its own CLI inside CWD, so a path that does not exist is reported as a missing Codex install.
  if [ ! -d "$CWD" ]; then
    echo "CWD_NOT_FOUND: $CWD does not exist; fix the CWD: header (it must be an absolute path to an existing directory)"; exit 1
  fi
  CC=$(select_companion)
  if [ -z "$CC" ]; then echo "CODEX_FAILED: no codex-companion.mjs found under ~/.claude/plugins/cache"; exit 1; fi
  printf '%s\n' "$CC" > "$WORK/companion"
  printf '%s\n' "$CWD" > "$WORK/cwd"
  printf '%s\n' "$NAME" > "$WORK/name"
  if [ "$MODE" = continue ]; then printf '%s\n' "$THREAD" > "$WORK/thread"; fi
  if [ "$MODE" = fork ]; then printf '%s\n' "$THREAD" > "$WORK/forked_from"; fi

  # Settled before the note is written: director_note tells the agent which
  # tools it has, and a default coming from the environment would otherwise
  # reach an ACP agent describing Codex's.
  # Reviews default to Codex regardless of the environment's default executor.
  local RESUME_ORIGINAL=0
  if [ "$MODE" = fork ]; then
    [ -n "$THREAD" ] || { echo 'THREAD_REQUIRED: fork requires the source thread id'; exit 1; }
    if ! grep -q '"fork-thread"' "$CC"; then
      echo 'FORK_UNSUPPORTED: the installed plugin has no --fork-thread support; reload an updated plugin or point CODEX_COMPANION at an updated checkout'
      exit 1
    fi
    RESUME_ORIGINAL=1
  elif [ "$MODE" = continue ] && grep -q 'executor-preset' "$CC"; then
    [ -n "$THREAD" ] || { echo 'THREAD_REQUIRED: continue requires the original thread id'; exit 1; }
    RESUME_ORIGINAL=1
  else
    if [ "$MODE" = continue ] && [ -z "$EXECUTOR" ]; then
      echo 'EXECUTOR_REQUIRED: this companion cannot restore the thread executor. Reload an updated plugin or explicitly set EXECUTOR to the original executor.'
      exit 1
    fi
    case "$MODE" in review|adversarial-review) EXECUTOR="${EXECUTOR:-codex}" ;; esac
    EXECUTOR="${EXECUTOR:-${CODEX_DIRECTOR_EXECUTOR:-codex}}"
  fi

  case "$SWARM" in
    ""|no|false) SWARM="" ;;
    yes|true) SWARM=yes ;;
    *) echo "CODEX_FAILED: SWARM must be 'yes' or 'no', got '$SWARM'"; exit 1 ;;
  esac
  if [ "$SWARM" = yes ]; then
    case "$MODE:$EXECUTOR" in
      investigate:agy|investigate:antigravity|implement:agy|implement:antigravity) ;;
      *) echo "CODEX_FAILED: SWARM is only supported for new investigate or implement tasks on EXECUTOR: agy (antigravity)"; exit 1 ;;
    esac
  fi
  if [ -n "$WORKSPACE_ROOTS" ]; then
    case "$MODE" in
      investigate|implement|continue|fork) ;;
      *) echo "CODEX_FAILED: WORKSPACE_ROOTS is only supported for task modes (investigate, implement, continue, fork)"; exit 1 ;;
    esac
    if { [ "$RESUME_ORIGINAL" = 0 ] && [ "$EXECUTOR" != codex ]; } || { [ "$RESUME_ORIGINAL" = 1 ] && [ -n "$EXECUTOR" ] && [ "$EXECUTOR" != codex ]; }; then
      echo "CODEX_FAILED: WORKSPACE_ROOTS is only supported for Codex tasks"; exit 1
    fi
    if ! grep -q '"workspace-root"' "$CC"; then
      echo "CODEX_FAILED: the installed plugin has no --workspace-root support; update it or point CODEX_COMPANION at an updated checkout"; exit 1
    fi
    if ! python3 - "$WORKSPACE_ROOTS" > "$WORK/workspace-roots" 2> /dev/null <<'PY'
import json, sys
roots = json.loads(sys.argv[1])
if not isinstance(roots, list) or not roots or not all(isinstance(r, str) and r.strip() for r in roots):
    raise ValueError("must be a non-empty JSON array of nonempty path strings")
for r in roots:
    sys.stdout.write(r.strip() + "\0")
PY
    then
      echo "CODEX_FAILED: invalid WORKSPACE_ROOTS (expected a non-empty JSON array of path strings)"; exit 1
    fi
  fi

  local CMD=() FOCUS CAND freehand_review_mode=""
  case "$MODE:$EXECUTOR" in
    review:freehand|adversarial-review:freehand)
      freehand_review_mode="$MODE"
      MODE=investigate ;;
  esac
  if [ -n "$COMMIT" ] && [ -z "$freehand_review_mode" ]; then
    echo "CODEX_FAILED: COMMIT is only supported for Freehand review modes"; exit 1
  fi
  case "$MODE" in
    investigate)
      if [ -n "$freehand_review_mode" ]; then
        write_freehand_review_prompt "$freehand_review_mode" || exit 1
      else
        write_task_prompt
      fi
      CMD=(node "$CC" task --cwd "$CWD" --prompt-file "$WORK/prompt.md" ${EFFORT:+--effort "$EFFORT"}) ;;
    implement)
      write_task_prompt
      CMD=(node "$CC" task --cwd "$CWD" --prompt-file "$WORK/prompt.md" ${EFFORT:+--effort "$EFFORT"} --write) ;;
    continue)
      cp "$WORK/brief.md" "$WORK/prompt.md"
      if [ -n "$THREAD" ] && grep -q '"thread"' "$CC"; then
        CMD=(node "$CC" task --cwd "$CWD" --thread "$THREAD" --prompt-file "$WORK/prompt.md")
      else
        CAND=$(node "$CC" task-resume-candidate --cwd "$CWD" --json 2>/dev/null | python3 -c 'import json,sys; print(((json.load(sys.stdin).get("candidate") or {}).get("threadId")) or "")')
        if [ -n "$THREAD" ] && [ "$CAND" != "$THREAD" ]; then
          echo "THREAD_MISMATCH: requested $THREAD but this plugin version can only resume its most recent task thread in this repo, which is ${CAND:-none}. Dispatch a fresh task instead, or continue without THREAD." > "$WORK/note"
          CMD=(false)
        else
          CMD=(node "$CC" task --cwd "$CWD" --resume-last --prompt-file "$WORK/prompt.md")
        fi
      fi
      [ -n "$EFFORT" ] && CMD+=(--effort "$EFFORT")
      [ "$WRITE" = yes ] && CMD+=(--write) ;;
    fork)
      {
        printf '本线程从线程 %s 分叉而来；原任务书及其中未完成的步骤不再约束本线程，一切以以下新任务书为准。\n\n' "$THREAD"
        cat "$WORK/brief.md"
      } > "$WORK/prompt.md"
      CMD=(node "$CC" task --cwd "$CWD" --fork-thread "$THREAD" --prompt-file "$WORK/prompt.md")
      [ -n "$EFFORT" ] && CMD+=(--effort "$EFFORT")
      [ "$WRITE" = yes ] && CMD+=(--write) ;;
    review|adversarial-review)
      FOCUS=""
      [ "$MODE" = adversarial-review ] && FOCUS="$(tr '\n' ' ' < "$WORK/brief.md")"
      if [ -n "$BASE" ]; then
        CMD=(node "$CC" "$MODE" --cwd "$CWD" --wait --scope branch --base "$BASE" ${FOCUS:+"$FOCUS"})
      elif [ "$(git -C "$CWD" ls-files --others --exclude-standard | wc -l)" -le 3 ]; then
        CMD=(node "$CC" "$MODE" --cwd "$CWD" --wait ${FOCUS:+"$FOCUS"})
      else
        {
          echo 'You are performing a code review. The working tree contains many untracked files; do not treat them as part of this change.'
          echo 'First determine the scope of the change yourself with git status --short and git diff (including --cached). If the brief below lists files, the brief takes precedence.'
          echo 'Report in review form: each finding with file:line, what can go wrong, the impact, and the concrete fix; ordered by severity. If there are no material findings, say so explicitly.'
          echo "Write the full review report as Markdown to $WORK/review.md, then end your reply with the findings in brief and that path."
          [ "$MODE" = adversarial-review ] && echo 'Take an adversarial stance: assume the change fails in subtle, high-cost ways. Focus on trust boundaries, data loss or duplication, retries and idempotency, concurrency and ordering, empty/timeout/degraded paths, and compatibility.'
          echo; echo '---- Brief ----'; cat "$WORK/brief.md"
        } > "$WORK/prompt.md"
        echo "NOTE: too many untracked files; ran this review as a task; full report: $WORK/review.md" > "$WORK/note"
        CMD=(node "$CC" task --cwd "$CWD" --prompt-file "$WORK/prompt.md")
      fi ;;
    *)
      echo "CODEX_FAILED: unknown MODE '${MODE}'"; exit 1 ;;
  esac
  # --model is Codex's; for another executor MODEL names that agent's own model
  # and is passed as --executor-model below.
  if [ "$RESUME_ORIGINAL" = 1 ]; then
    # The companion resolves the stored transport, command and arguments before
    # applying explicit overrides. Defaults from this shell must not reroute it.
    [ -n "$EXECUTOR" ] && CMD+=(--executor-preset "$EXECUTOR")
    [ -n "$MODEL" ] && CMD+=(--model "$MODEL")
    [ -n "$EXECUTOR_COMMAND" ] && CMD+=(--executor-command "$EXECUTOR_COMMAND")
    [ -n "$EXECUTOR_ARGS" ] && CMD+=(--executor-args "$EXECUTOR_ARGS")
    [ -n "$EXECUTOR_MODE" ] && CMD+=(--executor-mode "$EXECUTOR_MODE")
    [ -n "$EXECUTOR_PERMISSIONS" ] && CMD+=(--executor-permissions "$EXECUTOR_PERMISSIONS")
    [ -n "$EXECUTOR_EFFORT" ] && CMD+=(--executor-effort "$EXECUTOR_EFFORT")
  else
    [ -n "$MODEL" ] && [ "$EXECUTOR" = codex ] && CMD+=(--model "$MODEL")
    if [ "${CMD[2]:-}" = task ] && grep -q 'executor-preset' "$CC"; then CMD+=(--executor-preset "$EXECUTOR"); fi
  fi

  # EXECUTOR picks which agent runs the task. `codex` (the default) keeps every
  # existing flag; `dsh`, `antigravity` and `cca` select ACP launch presets, and `acp` is
  # any other ACP agent, which then needs EXECUTOR_COMMAND.
  if [ "$RESUME_ORIGINAL" = 0 ] && [ "$EXECUTOR" = codex ] && [ "${CMD[2]:-}" = task ] && grep -q 'executor-command' "$CC"; then
    # Named rather than left to the companion's default, which reads
    # $CODEX_COMPANION_EXECUTOR: an inherited value would otherwise quietly
    # overrule a brief that asked for Codex.
    CMD+=(--executor codex)
  fi
  if [ "$RESUME_ORIGINAL" = 0 ] && [ "$EXECUTOR" != codex ]; then
    # Gate on the mode that was asked for, not on the command that was built:
    # a review with more than three untracked files is rebuilt as a task, which
    # would otherwise let a review through to an agent that must not run one.
    case "$MODE" in
      investigate|implement|continue) ;;
      *) echo "CODEX_FAILED: EXECUTOR: $EXECUTOR only runs task-class modes (investigate, implement, continue); MODE: $MODE is Codex-only"; exit 1 ;;
    esac
    if ! grep -q 'executor-command' "$CC"; then
      echo "CODEX_FAILED: the installed plugin has no --executor support; install a newer plugin, or point CODEX_COMPANION at a checkout that has it"; exit 1
    fi
    case "$EXECUTOR" in
      dsh)
        # Since 2026-11-23 the acp-fork profile (dsh-zed-acp: fork, load, steering,
        # session modes) lives in the global installation next to acp, so any dsh
        # launcher that has it can run it. Default to acp-fork when the profile is
        # installed, else fall back to acp (no session modes on that one).
        local DSH_DEFAULT_ARGS='["--profile","acp"]'
        EXECUTOR_COMMAND="${EXECUTOR_COMMAND:-${CODEX_DIRECTOR_DSH_COMMAND:-}}"
        if [ -z "$EXECUTOR_COMMAND" ]; then
          EXECUTOR_COMMAND=$(command -v dsh || true)
          if [ -z "$EXECUTOR_COMMAND" ]; then
            echo "CODEX_FAILED: dsh not found; put it on PATH or set CODEX_DIRECTOR_DSH_COMMAND"; exit 1
          fi
        fi
        local dsh_home="${DSH_HOME:-$HOME/.dsh}"
        if [ -f "$dsh_home/profiles/acp-fork/package.json" ]; then
          DSH_DEFAULT_ARGS='["--profile","acp-fork"]'
        elif [ -n "$EXECUTOR_MODE" ] && [ -z "${CODEX_DIRECTOR_DSH_ARGS:-}" ] && [ -z "${EXECUTOR_ARGS:-}" ]; then
          echo "CODEX_FAILED: the acp profile has no session modes (acp-fork is not installed); use EXECUTOR_PERMISSIONS: ask or allow-once"; exit 1
        fi
        DSH_DEFAULT_ARGS="${CODEX_DIRECTOR_DSH_ARGS:-$DSH_DEFAULT_ARGS}"
        # Generic ACP defaults may name another agent's modes/models. Keep the DSH
        # profile's mode and model unless the brief selects one explicitly.
        unset CODEX_COMPANION_ACP_MODE CODEX_COMPANION_ACP_MODEL
        CMD+=(--executor acp --executor-command "$EXECUTOR_COMMAND" --executor-args "${EXECUTOR_ARGS:-$DSH_DEFAULT_ARGS}")
        # DSH exposes one-shot permissions, not an agent-specific session mode.
        EXECUTOR_PERMISSIONS="${EXECUTOR_PERMISSIONS:-allow-once}" ;;
      antigravity|agy)
        EXECUTOR_COMMAND="${EXECUTOR_COMMAND:-${CODEX_DIRECTOR_ANTIGRAVITY_COMMAND:-}}"
        if [ -z "$EXECUTOR_COMMAND" ]; then
          # Prefer the CLI binary over terminal wrappers that install hooks.
          if [ -x "$HOME/.local/bin/agy" ]; then EXECUTOR_COMMAND="$HOME/.local/bin/agy"
          else EXECUTOR_COMMAND=$(command -v agy || true); fi
        fi
        if [ -z "$EXECUTOR_COMMAND" ]; then
          echo "CODEX_FAILED: agy not found; install agy with the acp subcommand or set CODEX_DIRECTOR_ANTIGRAVITY_COMMAND"; exit 1
        fi
        unset CODEX_COMPANION_ACP_MODE CODEX_COMPANION_ACP_MODEL
        CMD+=(--executor acp --executor-command "$EXECUTOR_COMMAND" --executor-args "${EXECUTOR_ARGS:-[\"acp\"]}")
        EXECUTOR_PERMISSIONS="${EXECUTOR_PERMISSIONS:-allow-once}" ;;
      cca)
        if [ -z "$EXECUTOR_COMMAND" ]; then
          if [ -x "$HOME/.local/bin/cc-acp" ]; then EXECUTOR_COMMAND="$HOME/.local/bin/cc-acp"
          else EXECUTOR_COMMAND=$(command -v claude-agent-acp || true); fi
        fi
        if [ -z "$EXECUTOR_COMMAND" ]; then
          echo "CODEX_FAILED: cc-acp / claude-agent-acp not found; install @agentclientprotocol/claude-agent-acp or set EXECUTOR_COMMAND"; exit 1
        fi
        unset CODEX_COMPANION_ACP_MODE CODEX_COMPANION_ACP_MODEL
        CMD+=(--executor acp --executor-command "$EXECUTOR_COMMAND" --executor-args "${EXECUTOR_ARGS:-[]}")
        EXECUTOR_MODE="${EXECUTOR_MODE:-bypassPermissions}"
        EXECUTOR_PERMISSIONS="${EXECUTOR_PERMISSIONS:-allow-once}" ;;
      freehand)
        if [ -z "$EXECUTOR_COMMAND" ]; then
          local FREEHAND_BIN="${CODEX_DIRECTOR_FREEHAND_COMMAND:-}"
          if [ -z "$FREEHAND_BIN" ]; then
            if [ -x "$HOME/.local/bin/freehand" ]; then FREEHAND_BIN="$HOME/.local/bin/freehand"
            else FREEHAND_BIN=$(command -v freehand || true); fi
          fi
          if [ -z "$FREEHAND_BIN" ] || [ ! -x "$FREEHAND_BIN" ]; then
            echo "CODEX_FAILED: freehand not found; install freehand or set CODEX_DIRECTOR_FREEHAND_COMMAND"; exit 1
          fi
          EXECUTOR_COMMAND="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)/freehand-acp.sh"
        fi
        unset CODEX_COMPANION_ACP_MODE CODEX_COMPANION_ACP_MODEL CODEX_COMPANION_ACP_EFFORT
        EXECUTOR_EFFORT="${EXECUTOR_EFFORT:-${CODEX_DIRECTOR_EXECUTOR_EFFORT:-}}"
        local FREEHAND_ARGS
        FREEHAND_ARGS=$(python3 - "${EXECUTOR_ARGS:-}" "$MODEL" "$EXECUTOR_EFFORT" <<'PY'
import json, sys
raw, model, effort = sys.argv[1], sys.argv[2], sys.argv[3]
base = json.loads(raw) if raw else ["acp"]
if not isinstance(base, list) or not all(isinstance(x, str) for x in base):
    raise SystemExit(1)
prefix = []
if model:
    prefix += ["--model", model]
if effort:
    prefix += ["--effort", effort]
print(json.dumps(prefix + base))
PY
        ) || { echo "CODEX_FAILED: invalid EXECUTOR_ARGS (expected a JSON array of strings)"; exit 1; }
        CMD+=(--executor acp --executor-command "$EXECUTOR_COMMAND" --executor-args "$FREEHAND_ARGS") ;;
      acp)
        EXECUTOR_COMMAND="${EXECUTOR_COMMAND:-${CODEX_COMPANION_ACP_COMMAND:-}}"
        if [ -z "$EXECUTOR_COMMAND" ]; then
          echo "CODEX_FAILED: EXECUTOR: acp needs EXECUTOR_COMMAND or CODEX_COMPANION_ACP_COMMAND"; exit 1
        fi
        CMD+=(--executor acp --executor-command "$EXECUTOR_COMMAND")
        [ -n "${EXECUTOR_ARGS:-}" ] && CMD+=(--executor-args "$EXECUTOR_ARGS")
        # Mode ids are the agent's own, so an unknown agent gets no default.
        EXECUTOR_MODE="${EXECUTOR_MODE:-${CODEX_DIRECTOR_EXECUTOR_MODE:-}}" ;;
      *)
        echo "CODEX_FAILED: EXECUTOR must be 'codex', 'dsh', 'antigravity' (alias 'agy'), 'cca', 'freehand' or 'acp', got '$EXECUTOR'"; exit 1 ;;
    esac
    [ -n "$EXECUTOR_MODE" ] && CMD+=(--executor-mode "$EXECUTOR_MODE")
    if [ -n "$EXECUTOR_PERMISSIONS" ]; then
      if ! grep -q '"executor-permissions"' "$CC"; then
        echo "CODEX_FAILED: this plugin has no --executor-permissions support; update it or point CODEX_COMPANION at the updated checkout"; exit 1
      fi
      CMD+=(--executor-permissions "$EXECUTOR_PERMISSIONS")
    fi
    if [ "$EXECUTOR" != freehand ]; then
      [ -n "$MODEL" ] && CMD+=(--executor-model "$MODEL")
      # EFFORT is the reasoning budget of a Codex dispatch and means nothing to
      # another agent, so it is not what sets the rung here: EXECUTOR_EFFORT is,
      # and it asks for the most the model has. Which rungs exist depends on the
      # model the agent ends up on, and only the agent knows them. So the intent
      # goes out as written and the driver settles it against the options it
      # actually reports.
      case "$EXECUTOR" in
        antigravity|agy|cca) EXECUTOR_EFFORT="${EXECUTOR_EFFORT:-${CODEX_DIRECTOR_EXECUTOR_EFFORT:-}}" ;;
        *) EXECUTOR_EFFORT="${EXECUTOR_EFFORT:-${CODEX_DIRECTOR_EXECUTOR_EFFORT:-xhigh}}" ;;
      esac
      [ -n "$EXECUTOR_EFFORT" ] && CMD+=(--executor-effort "$EXECUTOR_EFFORT")
    fi
    # --effort above is Codex's; rebuild without it so the agent is not handed
    # both (unset would leave holes that set -u then trips over).
    local kept=() skip=0 arg
    for arg in "${CMD[@]}"; do
      if [ "$skip" = 1 ]; then skip=0; continue; fi
      if [ "$arg" = --effort ]; then skip=1; continue; fi
      kept+=("$arg")
    done
    CMD=("${kept[@]}")
  fi
  if [ "${CMD[2]:-}" = task ]; then
    # Policy: Codex tasks run without a sandbox (full read/write and network) unless the header says otherwise.
    # Read-only intent is expressed in the brief, not enforced by the sandbox.
    local explicit="$SANDBOX"; SANDBOX="${SANDBOX:-full}"
    if grep -rq 'danger-full-access' "$(dirname "$CC")"; then
      case "$SANDBOX" in
        full)    CMD+=(--sandbox danger-full-access) ;;
        network) CMD+=(--sandbox workspace-write --network) ;;
        default) ;;   # keep the plugin's own default (read-only, or workspace-write with --write)
        *)       echo "CODEX_FAILED: SANDBOX must be 'full', 'network' or 'default', got '$SANDBOX'"; exit 1 ;;
      esac
    elif [ -n "$explicit" ]; then
      echo "NOTE: the installed plugin has no --sandbox/--network options; SANDBOX: $explicit was ignored and Codex ran in the plugin's default sandbox" > "$WORK/note"
    fi
  elif [ "${CMD[2]:-}" = review ] || [ "${CMD[2]:-}" = adversarial-review ]; then
    # Same policy for Codex's native review: no sandbox, so it can build and run
    # tests while checking its findings. Review commands take --sandbox but not --network.
    local explicit="$SANDBOX"; SANDBOX="${SANDBOX:-full}"
    if grep -q 'codex-companion.mjs review .*--sandbox' "$CC"; then
      case "$SANDBOX" in
        full)    CMD+=(--sandbox danger-full-access) ;;
        network) CMD+=(--sandbox workspace-write) ;;
        default) ;;   # the plugin's own read-only review
        *)       echo "CODEX_FAILED: SANDBOX must be 'full', 'network' or 'default', got '$SANDBOX'"; exit 1 ;;
      esac
    elif [ -n "$explicit" ]; then
      echo "NOTE: the installed plugin's review has no --sandbox option; SANDBOX: $explicit was ignored and the review ran read-only" > "$WORK/note"
    fi
  fi

  if [ -f "$WORK/workspace-roots" ]; then
    local root
    while IFS= read -r -d '' root; do
      CMD+=(--workspace-root "$root")
    done < "$WORK/workspace-roots"
  fi

  if grep -q '"label"' "$CC"; then
    CMD+=(--label "$NAME")
  else
    echo 'NOTE: the installed plugin ignores NAME (no --label support)' >> "$WORK/note"
  fi

  echo "WORK=$WORK"
  if [ "${CMD[2]:-}" = task ] && grep -q 'case "message":' "$CC"; then
    if "${CMD[@]}" --background --json > "$WORK/launch.json" 2> "$WORK/log"; then
      python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["jobId"])' "$WORK/launch.json" > "$WORK/job"
      echo "JOB=$(cat "$WORK/job")"
    else
      # The companion failed before handing back a job id; report it in the same lines as a failed collect.
      echo "STATUS: failed"; echo "JOB: "; echo "NAME: $NAME"; echo "THREAD: "
      [ "$MODE" = fork ] && [ -n "$THREAD" ] && echo "FORKED_FROM: $THREAD"
      echo "ERROR: $(grep -m1 . "$WORK/log" || echo "the companion exited without a message; see $WORK/log")"
      exit 1
    fi
  else
    ( nohup "${CMD[@]}" > "$WORK/out.txt" 2> "$WORK/log" < /dev/null; echo $? > "$WORK/exit" ) > /dev/null 2>&1 < /dev/null & disown
  fi
  echo "STARTED"
}

do_collect() {
  WORK="$1"
  if [ -f "$WORK/job" ]; then
    python3 - "$WORK" <<'PY' || return 1
import json, pathlib, subprocess, sys, time
work = pathlib.Path(sys.argv[1])
cc, job_id, cwd = [(work / name).read_text().strip() for name in ("companion", "job", "cwd")]
name = (work / "name").read_text().rstrip("\n") if (work / "name").exists() else ""
requested_thread = (work / "thread").read_text().strip() if (work / "thread").exists() else ""
forked_from = (work / "forked_from").read_text().strip() if (work / "forked_from").exists() else ""
forked_line = ("\nFORKED_FROM: " + forked_from) if forked_from else ""
if not job_id:
    print("STATUS: failed\nJOB: \nNAME: " + name + "\nTHREAD: " + forked_line + "\nERROR: launch returned no job id; dispatch again")
    sys.exit(1)
deadline = time.monotonic() + 10
while True:
    try:
        raw = subprocess.check_output(["node", cc, "status", job_id, "--cwd", cwd, "--json"], stderr=subprocess.DEVNULL)
        job = json.loads(raw)["job"]
    except (subprocess.CalledProcessError, ValueError, KeyError):
        # status unavailable: report started and receive later updates through job events
        print("STATUS: started\nJOB: " + job_id + "\nNAME: " + name + "\nTHREAD: " + requested_thread + forked_line)
        sys.exit(0)
    (work / "status.json").write_bytes(raw)
    status = job["status"]
    if status not in ("queued", "running") or (status == "running" and job.get("threadId")):
        break
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        break
    time.sleep(min(1, remaining))
failed = status not in ("queued", "running", "completed")
print("STATUS: " + ("failed" if failed else "started"))
print("JOB: " + job_id)
print("NAME: " + name)
print("THREAD: " + (job.get("threadId") or requested_thread))
if forked_from:
    print("FORKED_FROM: " + forked_from)
if failed:
    error = job.get("errorMessage") or ((job.get("result") or {}).get("error") or {}).get("message")
    if not error:
        result = subprocess.check_output(["node", cc, "result", job_id, "--cwd", cwd, "--json"], stderr=subprocess.DEVNULL)
        stored = json.loads(result).get("storedJob") or {}
        error = stored.get("errorMessage") or ((stored.get("result") or {}).get("error") or {}).get("message")
    print("ERROR: " + (error or status).splitlines()[0])
    sys.exit(1)
PY
  else
    # Detached path (review modes): no job id at launch; the completion/failure event carries it.
    echo "STATUS: started"; echo "JOB: "; echo "NAME: $(cat "$WORK/name" 2>/dev/null)"; echo "THREAD: "
    echo "NOTE: started detached without a job id; the completion/failure event carries it, then read the output with result <job-id>"
  fi
  [ -f "$WORK/note" ] && cat "$WORK/note"
  return 0
}

# dispatch [input-file]: launch, then collect. The brief comes from the file or from stdin.
do_dispatch() {
  local input="${1:-}" launched
  if [ -z "$input" ]; then
    input=$(mktemp -d "${TMPDIR:-/tmp}/dispatch.sh.XXXXXX")/input.md
    cat > "$input"
  fi
  # launch prints WORK= / JOB= / STARTED for the building-block flow; dispatch reports only collect's lines.
  launched=$(do_launch "$input") || { printf '%s\n' "$launched"; return 1; }
  WORK=$(printf '%s\n' "$launched" | sed -n 's/^WORK=//p')
  do_collect "$WORK"
}

do_events() {
  local CC
  CC=$(select_companion)
  if [ -z "$CC" ] || ! grep -q 'case "events":' "$CC"; then
    echo "EVENTS_UNSUPPORTED: the installed plugin has no events subcommand; install a plugin version that has it"
    exit 2
  fi
  exec node "$CC" events "$@"
}

do_follow() {
  local CC
  CC=$(select_companion)
  if [ -z "$CC" ] || ! grep -q '"observe"' "$CC"; then
    echo "FOLLOW_UNSUPPORTED: the installed plugin has no observe subcommand; install a plugin version that has it"
    exit 2
  fi
  exec node "$CC" observe follow "$@"
}

do_message() {
  local CC cwd="$PWD" job="${1:-unknown}" args=() mode=()
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --cwd) [ "$#" -ge 2 ] || { echo "MESSAGE_FAILED job=$job usage: --cwd <repo>"; return 1; }; cwd="$2"; shift 2 ;;
      --interrupt|--queue)
        if [ "${#mode[@]}" -gt 0 ]; then
          echo "MESSAGE_FAILED job=$job --interrupt and --queue are two different intents; pass one"; return 1
        fi
        mode=("$1"); shift ;;
      *) args+=("$1"); shift ;;
    esac
  done
  job="${args[0]:-unknown}"
  if [ "${#args[@]}" -ne 2 ]; then
    echo "MESSAGE_FAILED job=$job usage: dispatch.sh message <job-id> <prompt-file> [--cwd <repo>] [--interrupt|--queue]"; return 1
  fi
  CC=$(select_companion)
  if [ -z "$CC" ] || ! grep -q 'case "message":' "$CC" 2>/dev/null; then
    echo "MESSAGE_UNSUPPORTED: the installed plugin has no message subcommand; install a plugin version that has it"
    return 2
  fi
  node - "$CC" "$cwd" "${args[@]}" ${mode[@]+"${mode[@]}"} <<'NODE'
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const [cc, cwd, job, file, ...flags] = process.argv.slice(2);
try {
  const reply = execFileSync(process.execPath, [cc, "message", job, "--prompt-file", path.resolve(cwd, file), "--cwd", cwd, ...flags],
    // The default 1 MiB buffer is smaller than a result carrying a turn's
    // partial changes, and an overflow does not just lose the reply: Node kills
    // the companion, so an interrupt already sent is reported as a failure.
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  // A queued message runs its turn as a job of its own, and that id is the only
  // handle on it: dropped here, the director first heard of the turn when a DONE
  // arrived for an id it had never been given.
  let queued = null;
  try { queued = JSON.parse(reply).queuedJobId ?? null; } catch {}
  console.log(`MESSAGED job=${job}${queued ? ` queued=${queued}` : ""}`);
} catch (error) {
  const detail = String(error.stderr || error.message).trim().split(/\r?\n/)[0];
  // A failed `--interrupt` does not mean nothing happened: the cancel may have
  // reached the agent and only the reply been lost. Saying "failed" alone reads
  // as "the task is untouched", which is how a running task gets abandoned.
  const note = flags.includes("--interrupt") ? " (the turn may already have been cancelled; check status)" : "";
  console.log(`MESSAGE_FAILED job=${job} ${detail}${note}`);
  process.exit(1);
}
NODE
}

do_answer() {
  local CC cwd="$PWD" args=()
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --cwd) [ "$#" -ge 2 ] || { echo 'usage: --cwd <repo>'; return 1; }; cwd="$2"; shift 2 ;;
      *) args+=("$1"); shift ;;
    esac
  done
  if [ "${#args[@]}" -ne 3 ]; then
    echo 'usage: dispatch.sh answer <job-id> <request-id> <answers-file> [--cwd <repo>]'; return 1
  fi
  CC=$(select_companion)
  node - "$CC" "$cwd" "${args[@]}" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const [cc, cwd, job, request, file] = process.argv.slice(2);
const prefix = `ANSWER_FAILED job=${job} request=${request}`;
try {
  if (!cc) throw new Error("no codex-companion.mjs found under ~/.claude/plugins/cache");
  const run = (...args) => execFileSync(process.execPath, [cc, ...args, "--cwd", cwd],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  const pending = () => {
    const live = JSON.parse(run("status", job, "--json")).job.live;
    if (live?.unavailable) throw new Error(live.unavailable);
    return live?.questions ?? [];
  };
  const requests = pending();
  const question = requests.find((item) => String(item.requestId) === request);
  if (!question) {
    console.log(`${prefix} no pending question with that request id`);
    if (requests.length) console.log(`pending: ${requests.map((item) => item.requestId).join(" ")}`);
    process.exit(1);
  }
  const answersFile = path.resolve(cwd, file);
  const answers = JSON.parse(fs.readFileSync(answersFile, "utf8"));
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) throw new Error("answers file must be a JSON map");
  const expected = question.questions.map((item) => item.id).sort();
  const got = Object.keys(answers).sort();
  if (JSON.stringify(expected) !== JSON.stringify(got)) {
    console.log(`${prefix} answer keys do not match question ids\nexpected: ${expected.join(" ")}\ngot: ${got.join(" ")}`);
    process.exit(1);
  }
  if (!expected.every((id) => Array.isArray(answers[id]?.answers) && answers[id].answers.length > 0 &&
    answers[id].answers.every((answer) => typeof answer === "string" && answer.trim()))) {
    throw new Error("each question requires a nonempty answers array of nonempty strings");
  }
  run("answer", job, "--request-id", request, "--answers-file", answersFile);
  if (pending().some((item) => String(item.requestId) === request)) throw new Error("still pending after answer");
  console.log(`ANSWERED job=${job} request=${request}`);
} catch (error) {
  const detail = String(error.stderr || error.message).trim().split(/\r?\n/)[0];
  console.log(`${prefix} ${detail}`);
  process.exit(1);
}
NODE
}

do_compact() {
  local CC cwd="$PWD" thread="" args=()
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --cwd) [ "$#" -ge 2 ] || { echo "COMPACT_FAILED usage: --cwd <repo>"; return 1; }; cwd="$2"; shift 2 ;;
      --thread) [ "$#" -ge 2 ] || { echo "COMPACT_FAILED usage: --thread <thread-id>"; return 1; }; thread="$2"; shift 2 ;;
      -*) echo "COMPACT_FAILED unknown option '$1' (usage: dispatch.sh compact (<job-id> | --thread <thread-id>) [--cwd <repo>])"; return 1 ;;
      *) args+=("$1"); shift ;;
    esac
  done
  local job="${args[0]:-}"
  if { [ -n "$job" ] && [ -n "$thread" ]; } || { [ -z "$job" ] && [ -z "$thread" ]; } || [ "${#args[@]}" -gt 1 ]; then
    echo "COMPACT_FAILED usage: dispatch.sh compact (<job-id> | --thread <thread-id>) [--cwd <repo>]"; return 1
  fi
  CC=$(select_companion)
  if [ -z "$CC" ] || ! grep -q 'case "compact":' "$CC" 2>/dev/null; then
    echo "COMPACT_UNSUPPORTED: the installed plugin has no compact subcommand; install a plugin version that has it"
    return 2
  fi
  node - "$CC" "$cwd" "$job" "$thread" <<'NODE'
const { execFileSync } = require("node:child_process");
const [cc, cwd, job, thread] = process.argv.slice(2);
const target = job ? [job] : ["--thread", thread];
const label = job ? `job=${job}` : `thread=${thread}`;
try {
  const raw = execFileSync(process.execPath, [cc, "compact", ...target, "--cwd", cwd, "--json"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  const parsed = JSON.parse(raw);
  const parts = ["COMPACTED"];
  if (parsed.jobId) parts.push(`job=${parsed.jobId}`);
  if (parsed.threadId) parts.push(`thread=${parsed.threadId}`);
  console.log(parts.join(" "));
} catch (error) {
  const detail = String(error.stderr || error.message).trim().split(/\r?\n/)[0];
  console.log(`COMPACT_FAILED ${label} ${detail}`);
  process.exit(1);
}
NODE
}

case "${1:-}" in
  dispatch)  do_dispatch "${2:-}" ;;
  launch)    [ "$#" -ge 2 ] || { echo "usage: dispatch.sh launch <input-file>"; exit 1; }; do_launch "$2" ;;
  collect)   [ "$#" -ge 2 ] || { echo "usage: dispatch.sh collect <WORK>"; exit 1; }; do_collect "$2" ;;
  companion) select_companion ;;
  worktree)
    shift; CC=$(select_companion) || exit 1
    [ -f "$(dirname "$CC")/worktree.mjs" ] || { echo 'WORKTREE_UNSUPPORTED: update the plugin or point CODEX_COMPANION at a checkout with scripts/worktree.mjs'; exit 2; }
    node "$(dirname "$CC")/worktree.mjs" "$@" ;;
  events)    shift; do_events "$@" ;;
  follow)    shift; do_follow "$@" ;;
  message)   shift; do_message "$@" ;;
  answer)    shift; do_answer "$@" ;;
  compact)   shift; do_compact "$@" ;;
  pane)      shift; CC=$(select_companion) || exit 1; node "$CC" pane "$@" ;;
  *) echo "usage: dispatch.sh dispatch [input-file] | launch <input-file> | collect <WORK> | companion | worktree (<source-repo> <new-directory> <new-branch> | remove <source-repo> <worktree>) | events --cwd <repo> | follow <job-id> --cwd <repo> [--after <cursor>] | message <job-id> <prompt-file> [--cwd <repo>] [--interrupt] | answer <job-id> <request-id> <answers-file> [--cwd <repo>] | compact (<job-id> | --thread <thread-id>) [--cwd <repo>] | pane [list|refresh|forget <n|name|task id>]"; exit 1 ;;
esac
