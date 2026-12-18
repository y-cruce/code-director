# code-director

English | [中文](README.zh-CN.md)

Make Claude Code hand off code reading, debugging, implementation, and code review to an executor agent -- Freehand, Antigravity (agy), Codex, or anything else that speaks ACP. Claude keeps only three jobs: talking to the user, writing the task brief, and judging the result.

Use it when you run Claude Code alongside at least one executor (Codex on a ChatGPT subscription, Antigravity, or another ACP agent) and you want Claude's context and output spent on judgement rather than on reading files and writing code.

## Codex main agent edition

Use [codex-director](skills/codex-director/SKILL.md) when Codex itself is the main agent. It delegates complete tasks through native `collaboration` tools, continues the same agent for follow-ups, receives questions and results through its mailbox, and verifies the returned work. Parallel writers use isolated directories; assigned executors do not recursively enter director mode.

Install from this checkout:

```bash
bash ./install-codex.sh
```

The installer links `codex-director` and `codex-executor` under `${CODEX_HOME:-$HOME/.codex}/skills` to this checkout and preserves any conflicting existing installation. Keep the checkout in place. The skill is available on the next Codex turn; invoke it with `$codex-director`, or describe a coding task that benefits from delegation. The host must expose native `collaboration` tools. This edition runs through those tools without an app-server or Claude plugin; small tasks stay with the main agent.

For a persistent routing rule, add the block in [docs/agents-md-snippet.md](docs/agents-md-snippet.md) to `~/.codex/AGENTS.md` or the target project's `AGENTS.md`. It covers native dispatch, follow-ups, concurrency, and verification.

## Claude Code edition: what it consists of

The Claude Code edition installs a skill with two scripts, a Codex skill for its executors, and one config snippet:

| File | Purpose |
|---|---|
| `skills/code-director/SKILL.md` | Working rules for the Claude main thread: what to delegate, how to write a brief, how to run things in parallel, how the review loop works |
| `skills/code-director/scripts/dispatch.sh` | All dispatch logic: picks the executor and its command by MODE, prepends the director note, starts the run through the plugin's `codex-companion.mjs`, waits, collects; `dispatch` starts a job in one call, `follow` blocks on a job's event stream until the director must act, `events` streams job events for SDK/headless consumers |
| `skills/code-director/scripts/context.sh` | Repository conclusions and discovery of rules and memory the executor needs |
| `skills/codex-executor/SKILL.md` | Codex skill a dispatched task follows: working rules, the shared-context procedure and the reply format |
| `docs/claude-md-snippet.md` | A routing rule for `CLAUDE.md` so that matching tasks always go through this path |

Flow:

```mermaid
sequenceDiagram
    participant U as User
    participant C as Claude main thread
    participant P as Codex plugin
    participant X as Codex

    U->>C: describes the task
    C->>C: loads code-director, writes a brief
    par parallel dispatch, one Bash call each
        C->>X: dispatch.sh dispatch (MODE: implement)
        C->>X: dispatch.sh dispatch (MODE: investigate)
    end
    Note over P: the pane draws each job's trace; the director channel delivers events
    X-->>P: job.completed (or question.opened, director.notified, job.failed)
    P-->>C: director channel message reaches the current turn
    C->>X: answers or reacts through the worker
    C->>X: MODE: adversarial-review (detached; reported by a job event)
    C->>X: MODE: continue, WRITE: yes (Codex fixes its own findings, same thread)
    X-->>P: job.completed
    C->>C: runs tests, spot-checks file:line claims
    C->>U: reports
```

## Shared context

Executors follow the `codex-executor` skill, which loads only for a task a main agent assigned; the director note names it, and a non-Codex executor gets its path to read. Before starting an investigation or implementation, executors run `context.sh rules` and read the listed rules and memory index, then `find` for related conclusions. The Claude route locates the startup directory from its transcript, with a session-ID fallback; when that information is unavailable, repository rules and conclusions still work. The Codex main agent names the same skill in each new executor message. Executors save a repository map if absent, check cited file:line evidence, run relevant checks, and return saved entry IDs and suggested memories. The main agent owns memory writes, summaries, entry verification and communication between tasks.

Conclusions are Markdown files under `<git-common-dir>/agent-context/entries/`, shared by all worktrees of that repository and outside tracked files. They record a commit, file blobs and source thread; `find` and `show` mark changed or missing files "可能过期" (possibly stale). Entries start `unverified`. The director checks evidence before verifying or retracting them. Verification changes status and preserves the original file hashes.

From a repository, use the Claude tool path below, or `${CODEX_HOME:-$HOME/.codex}/skills/codex-director/scripts/context.sh` on the Codex route:

```bash
CONTEXT=~/.claude/skills/code-director/scripts/context.sh
bash "$CONTEXT" rules --from /main-agent/startup --memory /path/to/memory/MEMORY.md
bash "$CONTEXT" find --kind repo-map
bash "$CONTEXT" find routing
bash "$CONTEXT" show <id>
printf '%s\n' 'Conclusion with path/to/file:line evidence.' | bash "$CONTEXT" save --kind code-path --title 'Routing path' --files path/to/file
bash "$CONTEXT" verify <id>
bash "$CONTEXT" retract <id> --reason 'Evidence no longer supports this conclusion'
bash "$CONTEXT" find --all
```

All commands accept `--cwd /path/to/repo`; `--files` paths are relative to that directory. `rules` accepts optional `--from` and `--memory`: it lists `CLAUDE.md` files above the target repository, including common ancestors of sibling worktrees and directories between startup and repository root, plus in-repository `CLAUDE.md` files where neither `AGENTS.md` nor `AGENTS.override.md` is present, and an existing memory index. Each listed `CLAUDE.md` is followed by existing whole-line `@path` imports, resolved relative to its directory with `~/` supported; imports expand one level and rule paths are deduplicated in order. Ancestor `AGENTS.md` and `AGENTS.override.md` files appear only when imported. Use `--source` to override the automatic `CODEX_THREAD_ID` source, and `--supersedes <id>` when saving a correction. Retracted entries are hidden unless `find --all` is used. Before dispatching new work the director searches for prior conclusions and continues their source thread when it belongs to this checkout; reviews keep a fresh thread.

## Relationship to the official Codex plugin

This depends on the Codex plugin for Claude Code. Every call to Codex goes through its `codex-companion.mjs` script. The recommended install is [y-cruce/codex-plugin-cc](https://github.com/y-cruce/codex-plugin-cc), a fork of [openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc) that includes `task --thread <id>` (submitted upstream as [#719](https://github.com/openai/codex-plugin-cc/pull/719)), background task control, durable observation, the tasks pane, and multi-executor support. This repo adds the delegation rules and dispatch script that use those capabilities. The old `codex-rescue` and `codex-task` forwarding agents are no longer part of the workflow.

## Install

Prerequisites:

1. Claude Code (tested with 2.1.259)
2. Codex CLI installed and logged in (tested with 0.152.1): `npm install -g @openai/codex && codex login`
3. The Codex plugin for Claude Code, installed from this fork of the official plugin: [y-cruce/codex-plugin-cc](https://github.com/y-cruce/codex-plugin-cc). code-director uses its `task --thread <id>`, tasks pane, director channel, and live controls. In a terminal:

   ```bash
   claude plugin uninstall codex@openai-codex   # only if the official one is installed
   claude plugin marketplace add y-cruce/codex-plugin-cc
   claude plugin install codex@y-cruce-codex
   ```

   Then run `/codex:setup` in Claude Code and confirm it reports ready.

Install this repo:

```bash
git clone https://github.com/y-cruce/code-director.git
cd code-director
./install.sh
```

The script links `~/.claude/skills/code-director`, and `${CODEX_HOME:-$HOME/.codex}/skills/codex-executor` for the dispatched tasks, to this checkout, so later edits and `git pull` take effect without reinstalling, and removes forwarding agents left by older versions. It also adds the Codex plugin's dispatch tools (`mcp__codex__dispatch`, `message`, `answer`, `result`, `status`, `tasks`, `cancel`) to `permissions.allow` in `~/.claude/settings.json`, so they run without a prompt; it keeps everything else in the file, does nothing if the rules are already there, and leaves a file that is not valid JSON untouched. Keep the checkout where it is; moving or deleting it breaks the link. Then append the snippet from `docs/claude-md-snippet.md` to `~/.claude/CLAUDE.md` and run `/reload-plugins` in Claude Code, or start a new session.

## Usage

No new commands. Talk to Claude as usual:

```
This endpoint returns 500 occasionally, find out why
Make order export asynchronous and send an email when it finishes
Review the changes on this branch
```

Claude loads code-director, writes a brief, dispatches it, acts on job events from the plugin, spot-checks, and reports. You can also name it directly: "ask codex to look into X".

With the plugin's `mcp__codex__tasks` tool, Claude can find a thread to continue or check what this session has running in one call. It lists this session's threads across repositories, newest first, with the name, thread id (`pending` until known), executor, status, latest job, and repository. Queued follow-up rounds share one line with their thread. Optional `query` filters names without regard to case, `cwd` limits the repository, `limit` sets the cap (default 20, range 1–100), and `all: true` includes other sessions' tasks created in the last 3 days with their session ids marked. Set `days` to a positive integer to widen that window. This session's threads have no age limit. Older matches are counted at the end. The first listing migrates older unindexed jobs once; later listings read this session's index. Indexes idle for 7 days expire; job records and state directories remain available.

### Brief format

What Claude hands to the worker script. A few header lines carry control parameters; after a blank line comes the body Codex reads:

```
MODE: implement
NAME: worker answer subcommand

## Goal
...
## Context
...
## Constraints
...
## Acceptance
...
```

| MODE | What it does | Writes files |
|---|---|---|
| `investigate` | Read code, trace call chains, find root causes | No |
| `implement` | Implement according to the brief | Yes |
| `continue` | Continue the original executor's thread | Brief intent; default full access already permits writes |
| `review` | Code review (Freehand `code-review` skill by default; Codex native review with `EXECUTOR: codex`) | No |
| `adversarial-review` | Challenge-style review; the body is the focus text (Freehand by default; Codex with `EXECUTOR: codex`) | No |

### Executors

`EXECUTOR` selects a new task's agent; omitted uses `$CODEX_DIRECTOR_EXECUTOR`, else Codex. Set `executor: "freehand"` (alias `"fhd"`), `executor: "agy"`, `executor: "pi"`, or `executor: "codex"` explicitly as needed. `review` and `adversarial-review` ignore `$CODEX_DIRECTOR_EXECUTOR` and default to Freehand (set `EXECUTOR: codex` for Codex's native review). `continue` restores the thread's original executor, ACP command and arguments; a conflicting explicit executor is rejected. The skill gives each task to one executor from start to finish: non-frontend tasks (unknown causes, backend code questions, backend feature builds and refactors, and simple, clear tasks such as settled small changes and targeted checks) are balanced across Freehand, `agy` and `pi` by recent thread counts (before the session's first dispatch the director counts the last 100 threads per executor with a Bash one-liner that prints only the counts, picks the one with the fewest, then rotates), and only `agy` or `pi` (balanced evenly; both default to Gemini 4 Neon High with separate quota pools) take frontend work and mixed frontend/backend changes. Freehand keeps its configured `high` effort; `max` is never used. Codex is dispatched only when the user asks for it. Every plan round goes to Freehand and `agy`/`pi` in parallel, since whether a plan has a real trade-off only shows once both plans are in. Beyond that, another executor joins only when a second independent view could change the decision: an auxiliary read-only investigation on the other side (`agy`/`pi` beside Freehand, Freehand beside `agy`/`pi`) when the first round found no checkable cause or the conclusion carries high impact. A change is reviewed by the executor that did not write it: changes written by `agy`, `pi` or other executors go to Freehand `review`/`adversarial-review`; changes written by Freehand, all frontend reviews, and user-requested `agy`/`pi` reviews run as read-only `agy` or `pi` (balanced) `investigate`.

Older companions without `executor-preset` require the original executor explicitly on `continue`; update and reload the plugin for automatic restoration. Per-executor question and notification commands live in `codex-executor`; when a companion lacks `ask-director`, dsh puts questions in its final reply.

| EXECUTOR | Agent | Extra headers |
|---|---|---|
| `codex` (fallback without an environment default) | Codex through the plugin's app-server | — |
| `dsh` | DeepSeek Harness over ACP; lookup: `EXECUTOR_COMMAND`, `CODEX_DIRECTOR_DSH_COMMAND`, then PATH `dsh`; default args: `CODEX_DIRECTOR_DSH_ARGS`, else `acp-fork` when that profile is installed | `EXECUTOR_ARGS`, `EXECUTOR_MODE` (`default`/`plan` on the community profile), `EXECUTOR_PERMISSIONS` (`allow-once` by default, or `ask`) |
| `antigravity` (alias `agy`) | CLI `agy acp`; prefers `~/.local/bin/agy`, then PATH; override with `EXECUTOR_COMMAND` / `CODEX_DIRECTOR_ANTIGRAVITY_COMMAND` | `EXECUTOR_ARGS`, `EXECUTOR_MODE`, `EXECUTOR_PERMISSIONS` (`allow-once` by default, or `ask`), `SWARM` (`yes` on new `investigate`/`implement` tasks) |
| `freehand` (alias `fhd`) | Freehand over ACP (`freehand acp`); default launcher `freehand-acp.sh` trusts `cwd` via `session.set_trust` then runs `freehand` (`CODEX_DIRECTOR_FREEHAND_COMMAND`, `~/.local/bin/freehand`, or PATH) | `EXECUTOR_ARGS` (`["acp"]` by default), `MODEL` (`--model` before `acp`), `EXECUTOR_EFFORT` (`--effort` before `acp`) |
| `pi` | Pi (`@earendil-works/pi-coding-agent`) over ACP via `pi-acp` (`EXECUTOR_COMMAND`, `CODEX_DIRECTOR_PI_COMMAND`, or PATH `pi-acp`) | `EXECUTOR_ARGS` (`[]` by default), `MODEL`, `EXECUTOR_EFFORT` (`thought_level`) |
| `acp` | Any other agent speaking the Agent Client Protocol on stdio | `EXECUTOR_COMMAND` (required), `EXECUTOR_ARGS` (a JSON array), `EXECUTOR_MODE` |

DSH selects an explicit `EXECUTOR_COMMAND`, then `CODEX_DIRECTOR_DSH_COMMAND`, then `dsh` on PATH. Default arguments come from `CODEX_DIRECTOR_DSH_ARGS` (a JSON array) when set; otherwise `["--profile","acp-fork"]` when the `acp-fork` profile is installed in `$DSH_HOME`, and `["--profile","acp"]` otherwise (the stock `acp` profile has no modes and rejects `EXECUTOR_MODE`). `EXECUTOR_ARGS` overrides any default. `acp-fork` is the community plugin `@8kugames/dsh-zed-acp` `0.3.11` installed as a profile of the global dsh (`0.2.2-rc.5`); it shares `~/.dsh` with the web UI. The former isolated runtime under `~/.local/share/dsh-fork/` was retired on 2026-11-23.

Dispatch with `EXECUTOR: dsh`; continue with `MODE: continue` and `THREAD: <the returned session id>` to restore that thread's recorded command and profile, including the old launch configuration for existing DSH threads. A finished round can close its process: continuation uses `session/resume`, while the plugin keeps event history. The optional community adapter includes `_session/steering`, `default`/`plan` modes, and `session/load`. Steering keeps the original prompt open. `message --queue` starts a later round; `--interrupt` cancels the current turn and starts its replacement. The default permission policy selects only `allow_once`; `EXECUTOR_PERMISSIONS: ask` forwards permission choices. An omitted `MODEL` keeps DSH's configured model. Set `CODEX_DIRECTOR_EXECUTOR=dsh` to choose it by default. [Installation and rollback](skills/code-director/references/executors.md) keep the two homes' session stores separate; to roll back new dispatches, specify the original `dsh` executable and `EXECUTOR_ARGS: ["--profile","acp"]`.

Antigravity runs the installed CLI's `agy acp` (verified with 1.5.6), reusing the CLI login and MCP configuration. The preset prefers `~/.local/bin/agy` over PATH terminal wrappers. Set `EXECUTOR: antigravity` (or native `executor: "antigravity"`). `EXECUTOR_ARGS` defaults to `["acp"]`; `EXECUTOR_MODE` selects an advertised mode (`default`, `accept-edits`, `auto`, `plan`). Permissions default to `allow-once`; the subprocess inherits the companion's network environment.

The CLI reads `~/.gemini/config/mcp_config.json` itself, including `serverUrl` HTTP entries. No separate helper or alias conversion is needed.

Steering works while agy's prompt is active, including while commands run. If agy returns `end_turn` with unfinished commands, the job waits for native tool statuses and automatically continues in the same job. The driver refuses steer during this wait. Use queue or interrupt. Background commands keep running after interrupt unless the new instruction stops them. Waits share a 30-minute limit. On timeout, the driver reports the remaining commands. Native `IsDaemon: true` commands are excluded. See the plugin's `scripts/agy-acp/README.md` for details and rollback.

`agy` is an equivalent alias for `antigravity`: both work in `executor` and `EXECUTOR`, and can continue the same session. The skill's installation is a symlink to this checkout, so a new Claude Code session reads the updated skill. With an older plugin whose tool schema lacks these names, it uses `executor: "acp"` with the absolute CLI path, `["acp"]` arguments and `allow-once` permissions; both Bash preset names are also available.

For large multi-part tasks that need parallel workers inside one job, set `swarm: true` (`SWARM: yes` on Bash) on a new `investigate` or `implement` dispatch to `agy`/`antigravity`. `dispatch.sh` puts `/swarm ` at the start of the prompt so `agy acp` loads its native swarm coordinator skill, appends headless swarm rules (no `narrator`, keep `monitor`, pass the absolute `CWD` to workers, keep workers on `workspace: "inherit"` with disjoint file ownership since multi-root ACP sessions cannot `share`/`branch` non-Git skill directories, add no reviewer or verifier members and run only executable checks, listing commits per work package, and verify in `CWD` before `[done]`; Freehand reviews the delivered commits afterwards), and the plugin renders readable swarm tool rows, member statuses, and split final replies in the tasks pane. Swarm is opt-in and quota-heavy; while workers run, the main ACP stream stays quiet, so `status` automatically surfaces the swarm's member roster, recent board posts, and real activity age from local swarm state, and long tasks can optionally request milestone checkpoints via `notify-director`.

Install the shared executor skill for both Antigravity CLI and ACP from this checkout:

```bash
mkdir -p ~/.gemini/antigravity-cli/skills
ln -s "$PWD/skills/codex-executor" ~/.gemini/antigravity-cli/skills/codex-executor
```

The directory link includes `scripts/context.sh` and keeps the installed skill synchronized with this checkout. A new Antigravity session discovers it.

Freehand (`EXECUTOR: freehand` / `fhd`, or `executor: "freehand"` / `"fhd"`) runs `skills/code-director/scripts/freehand-acp.sh` by default (unless `EXECUTOR_COMMAND` is explicitly set), looking up `CODEX_DIRECTOR_FREEHAND_COMMAND`, executable `~/.local/bin/freehand`, then `freehand` on PATH. The launcher marks an undecided task `cwd` as trusted using Freehand's own `session.set_trust` (so `AGENTS.md` and project skills load in fresh linked worktrees without overriding an explicit `untrusted` setting), syncs enabled Codex user skills (`$CODEX_HOME/skills` and `~/.agents/skills`, plus this repo's `skills/codex-executor` and `skills/code-review`) into `~/.freehand/skills` as symlinks, and execs `freehand acp`. For new sessions, `MODEL` and `EXECUTOR_EFFORT` (`none|low|medium|high|xhigh|max`) are converted to `--model` and `--effort` before `acp`; omitting both keeps Freehand's own defaults. Both apply to new sessions only—omit them on `continue` (passing `MODEL` on `continue` fails with `UNSUPPORTED_CAPABILITY`). `continue` restores the thread through `session/load` while discarding history replay before the new turn starts, and mid-turn `steer` automatically interrupts and replans in the same session.

Pi (`EXECUTOR: pi`, or `executor: "pi"`) runs `pi-acp` (looking up `EXECUTOR_COMMAND`, `CODEX_DIRECTOR_PI_COMMAND`, then `pi-acp` on PATH; default args `[]`, with `PI_SKIP_VERSION_CHECK=1` unless set). `MODEL` and `EXECUTOR_EFFORT` map to `pi-acp`'s `model` and `thought_level` options (omitting either keeps Pi's own defaults). `continue` restores sessions via `session/load` while dropping history replay, and mid-turn `steer` uses `_session/steering`.

`MODEL` names the executor's own model.

`review` and `adversarial-review` default to Freehand (using the `code-review` skill); set `EXECUTOR: codex` for Codex's native review. On Freehand, pass `BASE` for committed branch changes, `COMMIT` for one commit, or omit both for uncommitted changes. For `adversarial-review`, put the focus in the brief. Read the review with `result <job-id>`.

ACP agents send notes with `node "$CODEX_ACP_COMPANION_PATH" notify-director "message"`. agy asks natively; dsh uses the blocking `ask-director --question "Question" --options '["First","Second"]'` subcommand on the same companion. It prints the answer, accepts free text, and exits nonzero on cancellation or the ten-minute deadline. DSH bash uses `timeoutMs:600000`; collect the same job with `job_output` if promoted to background. Without a model override, new agy sessions follow `~/.gemini/antigravity-cli/settings.json`; explicitly chosen models default to high (when offered); continue keeps the existing effort unless explicitly changed.

Read-only is brief intent under default full access; ACP permissions follow the agent's modes, not Codex sandbox flags. Active ACP queue returns a separate job id, active Codex queue stays in the same job, and idle queue creates a new job for either. Pending questions reject steer but allow queue. ACP interrupt retains files without a partialChanges report. DSH steer needs its extension; periodic question reminders run only in Monitor mode. agy new/resume add HOME and linked skills to file-tool scope and name the task's cwd in the appended system prompt. The CLI does not generate the old workflow skill, so its Git exclusion has been removed.

Required header: `NAME` is a few words describing the task, truncated to 80 characters. It appears after `JOB:` in dispatch/collect output and, with a plugin supporting `task --label`, beside the job ID in status and events; older plugins print a note and launch without the label. Review commands carry the label as well.

Optional headers: `EFFORT` (`medium` / `high` / `xhigh` / `max` / `ultra`; left out, a new task runs at `model_reasoning_effort` from your Codex config and `continue` keeps its thread's last level), `MODEL` (defaults to the model in your Codex config), `BASE` (base ref for review modes), `COMMIT` (Freehand reviews, mutually exclusive with `BASE`), `THREAD` (the thread `continue` resumes), `SIBLINGS` (one line naming other running Codex tasks, shown to Codex), `CWD` (repository to run in; must match the thread's `cwd` on `continue`), `WORKSPACE_ROOTS` (JSON array of extra workspace root paths for cross-repo Codex task modes, forwarded as repeatable `--workspace-root`).

### Thread continuity

Codex has a very large context window, and a thread keeps everything Codex has read so far. Follow-ups on the same problem are faster and more accurate inside the same thread, so the skill keeps **one Codex thread per problem**:

- Every task result comes back with a `THREAD: <id>` line.
- Sequential follow-ups on the same problem (more investigation, a follow-up question, implementing what was found, fixing review findings) use `MODE: continue` with that `THREAD:` in the header.
- When two or more parallel tasks need the same prior investigation or context (such as parallel worktree implementations from one investigation, or competing approaches), `continue` the original thread for one route if useful and dispatch fresh tasks for the rest whose briefs cite the shared context entry IDs.
- The thread is chosen by the context the next task needs. Implementing or verifying end to end what an investigation, verification or plan concluded continues that thread, even when the task switches from reading to writing or touches other files. A brief that would point a fresh task at an earlier thread's report goes to that thread instead; a thread still running gets the next step queued with `message --queue`. Reviews and independent second opinions start fresh.
- Implementation runs in two rounds on one thread: an `investigate` that returns the minimal plan without editing files, then, once Claude has trimmed and approved it, a `continue` with `WRITE: yes` that builds only the approved scope. The plan round sends the same brief to Freehand and `agy`/`pi` in parallel; Claude compares the two plans and builds on the chosen thread (frontend builds stay on `agy`/`pi`). A simple task skips the plan round and goes to Freehand (`agy`/`pi` for frontend) as one `implement`: its requirement is settled (by the user or an approved mockup), it adds to one repository without new modules, it changes no shared interface, schema, live default path, production write or money flow, and its result can be checked directly.
- When a long idle Codex thread has accumulated heavy context before its next `continue`, compact it manually with `bash ~/.claude/skills/code-director/scripts/dispatch.sh compact (<job-id> | --thread <thread-id>) [--cwd <repo>]` (Codex-only, idle threads only; prints `COMPACTED [job=<id>] thread=<thread>`, `COMPACT_FAILED ...`, or `COMPACT_UNSUPPORTED:` with exit 2).
- dispatch.sh checks the requested thread against the one the plugin is about to resume and refuses with `THREAD_MISMATCH` rather than silently continuing the wrong thread.

With a plugin that supports `task --thread <id>` ([openai/codex-plugin-cc#719](https://github.com/openai/codex-plugin-cc/pull/719)), dispatch.sh resumes exactly the requested thread, so problems can be interleaved freely. Older plugin versions can only resume the most recent finished task thread of the current Claude session in the repo; there dispatch.sh falls back to a candidate check, and Claude avoids starting other task-class jobs in that repo between two `continue` calls.

### Checking progress

While Codex is running, `/codex:status` lists the running and recently finished jobs in the current repo with their current phase. `/codex:result <job-id>` shows the full output of one job. The tasks pane follows the end of a growing trace while you stay at the bottom and stops following when you scroll up; a finished task remains in the pane for six minutes. `/codex:tasks refresh` rebuilds the pane from disk and `/codex:tasks forget <n | name>` hides one row; the director does the same from Bash with `dispatch.sh pane refresh` and `dispatch.sh pane forget <n | name | task id>`, and `dispatch.sh pane list` shows each row's pane status beside its status on disk. None of these touch job files.

With a plugin supporting these features and Claude Code 2.1.299 or later, pending questions, failures and completions use your notification channel. Both the task name and status are clickable; sessions without a drawing surface explain why the pane cannot be shown. In the target position of `/codex:tasks`, `/codex:tasks forget` or `/codex:message`, type part of a name or ID and press Tab to insert the matching ID. Message suggestions include only running tasks; use `/codex:answer` for pending questions. The input below the task list sends directly to the selected task (`Enter` steers, `ctrl+x enter` queues, `ctrl+x ctrl+s` interrupts) with a `[From user via tasks pane]` prefix; the executor follows it and notifies the director only when it materially changes the task direction.

## Design decisions

**Codex output is never compressed.** Claude reads Codex's result with `result <job-id>`, unchanged. Claude's context is saved by the division of labor itself (Claude does not read files or write code), not by truncating or summarizing Codex's answer.

**One thread per problem, review only when it earns its cost.** For code changes, `implement` runs first (or `investigate` then `continue` with the implementation when the affected area is unclear). When the implementation comes back, Claude judges whether an `adversarial-review` is worth its cost for this particular change and says so either way. Findings go back to the same thread via `continue` to fix. A problem gets at most one review round; after the fixes Claude verifies with tests and wraps up without reviewing again.

**Parallel writes use fresh per-task worktrees with copy-on-write files, a per-repo cap, and shared dependency caches.** The director creates a fresh worktree for each parallel writer and passes its absolute path as `CWD:`:

```bash
bash ~/.claude/skills/code-director/scripts/dispatch.sh worktree /abs/source-repo /abs/new-worktree worker/topic
bash ~/.claude/skills/code-director/scripts/dispatch.sh worktree remove /abs/source-repo /abs/worktree
```

Newer plugins count registered linked worktrees per repository with `git worktree list --porcelain` (excluding the main checkout) and cap each repository independently at 20 by default (submodule repositories are counted separately; adjustable via `CODEX_WORKTREE_MAX_SLOTS`), refusing creation once the cap is reached and listing each existing worktree's path, branch, and dirty/clean status without creating a directory or branch. When the cap is full, remove finished worktrees first with `worktree remove`, and let extra write tasks wait until one is removed.

When creating a worktree, the helper registers independent Git metadata and pins source HEAD. It clones unchanged tracked files on supported filesystems (APFS on macOS, requiring Python 3 for native `clonefile`), uses Git for source edits or missing files, and reports `clonedFiles`, `copiedFiles` and `checkoutFiles`; ordinary copies do not prove disk savings. Untracked dependencies, outputs and session data are not copied. Keep the source stable during creation. Older plugins use `git worktree add -b worker/topic /abs/new-worktree <base-sha>` instead.

Plugin 1.4.45 adds nested Git submodules and checked removal. Each submodule gets independent Git metadata and objects at the commit recorded by its parent; local source repositories are preferred, otherwise Git clones from the configured URL with its normal access requirements. Missing pinned commits are fetched from that URL even if the source is initialized. Existing object files use copy-on-write where possible, reported as `clonedObjectFiles` / `copiedObjectFiles`; no object hard links or alternates remain on success. The `submodules` receipt lists paths, commits, local/remote sources and `fetchedFromRemote`. Initialization may add normal submodule registrations to the main repository's shared config. Failed access or verification retains the incomplete directory; do not dispatch into it. Detection uses Git's gitlink entries, not merely the presence of `.gitmodules`.

Executors work only in the assigned directory, check symlinks and absolute paths before builds, keep writable build outputs local, and reuse shared immutable dependency caches (Maven: use `~/.m2/repository` directly, never copy or clone `~/.m2`, and never point `-Dmaven.repo.local` elsewhere; Go: share global `GOMODCACHE`/`GOCACHE`; Node: prefer `pnpm`). Never hard-link or symlink shared writable outputs. Commit submodule changes before updating the parent's gitlink and report commits that need preservation. After integration and stopping tasks, the director removes the worktree with `dispatch.sh worktree remove <source-repo> <worktree>`. Removal refuses for uncommitted, untracked or ignored files, for parent `HEAD` commits not reachable from any branch, tag or remote ref (on newer plugins, listing their SHAs), and for new submodule commits outside the recorded initial refs and remote-tracking refs. Only after those checks does it use Git's force flag required for initialized submodules. The parent branch is retained. Pane expiry does not reclaim directories, and a worktree must stay in place while its thread still needs `continue`. Read-only source investigations may use a shared checkout at a pinned SHA; tests that write files need isolation too.

**Detached start, events instead of waits.** Task runs use native background jobs; `dispatch` checks startup for up to 10 seconds, returning early once the job is running with a thread ID or has finished. A job that fails during this check, or a launch the companion rejects, returns `STATUS: failed` with an `ERROR:` line; later completion, questions, and notes come back through the plugin's director channel. Default Freehand reviews return a job id at dispatch; explicit Codex native reviews start as a detached process and their completion or failure event supplies the job id.

**Decision logic lives in shell, not in the model's judgment.** The script selects the review target and executor from the dispatch headers. Claude pastes the brief into `dispatch.sh dispatch` and fills in nothing else.

**Simple tasks are not delegated.** Anything Claude can finish in about three tool calls without understanding unfamiliar code (a lookup, a grep, a few-line fix at a known place, running a command) is done directly; a dispatch costs a brief and at least a minute of waiting.

**Claude writes the documents.** Human-facing documents and pages are not delegated; Codex only gathers material. This rule constrains Claude's side only and is not written into briefs, so Codex updating comments or a README while coding is left alone.

## Known limitations

- Edits to the skill in `~/.claude/skills/` do not take effect in the current session until `/reload-plugins` or a new session.
- The plugin's `review` mode does not accept focus text; only `adversarial-review` does.
- `continue` starts a later turn. For an active task use `message` or `answer`; older plugins without live controls must wait for completion.
- When a local managed `codex app-server daemon` is running (and `CODEX_COMPANION_DISABLE_DAEMON` is not set), the plugin connects to that shared daemon and calls `thread/unsubscribe` when jobs finish, so finished threads are no longer held locked by an old broker. Without the daemon, the plugin falls back to spawning one shared Codex runtime per Claude session and plugin install path; after switching the plugin install (for example from `codex@openai-codex` to `codex@y-cruce-codex`), start a new Claude session so threads created under the old install are released.
- Tested on macOS only. The scripts use `python3` and standard shell tools; Linux should work but is untested.

## Live Corrections and Answers

Corrections to running work default to steering in the same job, thread and turn: `/codex:message <job-id> <text>`, or `mcp__codex__message` with `delivery` omitted or set to `"steer"`. Codex uses native `turn/steer`; agy uses a concurrent `session/prompt` and waits for the newest response; DSH with its extension uses `_session/steering`. The plugin supports these ACP paths when it reports `midTurnSteer: true`. Do not choose queue just because an executor uses ACP. Use `--queue` for an instruction intended for the next turn, and `--interrupt` when the current turn must stop immediately. If steering is unavailable or the turn ended, check status and choose by intent; continue a finished job. Existing edits and write permissions remain. Submission or acceptance does not prove that the model has followed the instruction.

For automatic corrections, run `bash ~/.claude/skills/code-director/scripts/dispatch.sh message <job-id> <prompt-file> --cwd <repo> [--interrupt|--queue]`: success prints only `MESSAGED job=<id>` (with `queued=<id>` appended for `--queue`: the job the queued turn will run as); failure prints `MESSAGE_FAILED job=<id> <reason>` and exits nonzero; an unsupported plugin prints `MESSAGE_UNSUPPORTED:` and exits 2. There is no relay agent: the director sends every correction through this worker call. The two flags are two different intents and cannot be combined: `--interrupt` when the current turn must stop, `--queue` when the correction should become the next turn once this one ends. Both work on Codex and on an ACP agent. With no flag, delivery requires the executor's `midTurnSteer` capability: Codex supports it, agy supports native concurrent prompts, and DSH advertises the steering extension. See the plugin's `scripts/agy-acp/README.md` for CLI setup and rollback.

A new round on the same problem is another `dispatch` with `MODE: continue` and its `THREAD:`. Pending questions refuse steer; answer through `answer`. Explicit queue remains available for later instructions.

For a structured question, the director receives a `question_opened` channel event with the request id, question ids, full text and options while Codex remains active. It supplies an answers-map JSON file, such as `{"<question-id>":{"answers":["<option>","user_note: <why and what to keep>"]}}` (the note entry is optional), through `/codex:answer <job-id> --request-id <id> --answers-file <path>`, using those question IDs as keys. Answered requests are excluded from replay; if an event stream reports `QUESTION_PENDING`, check status before answering again. Questions time out after 10 minutes. `/codex:status <job-id>` exposes pending messages, questions, notifications, and interruption state.

From Bash, use `dispatch.sh answer <job-id> <request-id> <answers-file> --cwd <repo>`. It checks the pending request, exact question IDs, and nonempty answers before sending, then checks status again; success prints `ANSWERED job=<id> request=<id>`, and failure prints `ANSWER_FAILED` with details and exits 1. `--cwd` can appear anywhere after `answer` and defaults to the current directory; relative answers-file paths resolve against that directory.

**Nothing waits on a job.** The director dispatches the brief and moves on; the call returns in seconds with the job id and thread. Start Claude Code with `claude --dangerously-load-development-channels plugin:codex@y-cruce-codex` to enable the plugin's director channel (1.4.58+; confirm it at startup). Once its probe confirms delivery, completion, questions, notes and failures arrive as `<channel source="plugin:codex:director" event="..." job="...">` messages during the current turn or wake an idle session. Events of a job a subagent dispatched go to that subagent. The tasks pane draws the live trace; `/codex:tasks` opens or closes it, and `/codex:tasks <number | name>` switches between tasks. Native Codex reviews start detached. Their completion or failure event supplies the job id. Freehand reviews return a job id at dispatch. Read the full output with `result <job-id>` or the review file when an event provides `report=<path>`.

The plugin manages fallback delivery when the channel is unavailable, including Monitor watches for older producers and ACP worker-exit recovery. In SDK/headless sessions without plugin hooks, consume `dispatch.sh events --cwd <repo>`, or use `dispatch.sh follow <job-id> --cwd <repo>` to block on one job. An event stream ends with `IDLE_EXIT` after an hour without an active job; restart it before the next dispatch. Unknown `events` and `follow` options are rejected with the supported options named.

Executors know who started them. For `investigate` and `implement`, the worker script prepends only a minimal note to the brief: the task was started by a director agent rather than a human, where to load `codex-executor` (`$codex-executor` for Codex, its path for other executors), and per-task values (`SIBLINGS:`, startup directory, memory index, and any `WORKSPACE_ROOTS`). Shared rules live once in `codex-executor` — including worktree/cache/submodule handling, not coordinating directly with sibling tasks, and each executor's question and mid-run notification channels (`request_user_input` and `notify_director` for Codex; native questions or `ask-director`, plus `notify-director`, for ACP). Mid-run notes arrive as a `director_notified` event while the job keeps running, carrying `pending_request=<id>` when a structured question was open at that moment so the director answers it instead of sending a message. Tasks never talk to each other; the director relays.

All command selection, review fallbacks, and the director note live in `skills/code-director/scripts/dispatch.sh` (`dispatch` is `launch` plus `collect`), so the logic can be tested with `bash -n` and a stub companion.

Native next-turn queues are distinct from these mid-turn controls. Update the installed plugin and restart the Claude session to use the new broker; editing this checkout does not update installed copies.

## License

MIT
