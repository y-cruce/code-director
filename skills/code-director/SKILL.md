---
name: code-director
description: A way of working where another coding agent executes and the director (main agent) only directs. Load this skill for code investigation, debugging, implementation, frontend design, review or a second opinion, and whenever the user says "ask codex", "let codex look", "use codex", or names another executor such as dsh, Antigravity (agy), freehand (fhd), qoder, or pi. Each task goes to one executor end to end: non-frontend tasks (unknown causes, backend feature builds and refactors, simple clear tasks) are balanced across Freehand, Antigravity (agy) and Pi (pi) by recent dispatch counts, and all frontend work and mixed frontend/backend changes go to agy or pi, balanced evenly (each uses its own configured model, with separate quota pools). A plan round goes to Freehand and agy/pi in parallel when two or more workable approaches exist or a wrong choice would be costly to redo; otherwise one executor plans and builds. Follow the process to dispatch the work; the director only writes the brief, judges the result, and makes the calls.
---

# Code director mode

The scarce resource is the main thread's context and output. Executors read and write the code; you spend your context on four things: talking to the user, writing briefs, judging results, and making the calls.

- **Dispatch the reading.** "Where is X handled", "why does this happen": write a brief and let an executor read. Checking the `file:line` a result cites is judging, and you do that yourself.
- **Dispatch the writing.** Specify the change, let an executor implement it, then judge.
- **Dispatch whole problems.** One task goes from reading the code to a verified result; an approved plan, audit, verification or design `continue`s the same thread (see "Thread continuity").
- **Run independent work in parallel.** A job takes minutes. Dispatch independent work together and keep working while it runs.
- **Ask for results you can check.** Every brief carries acceptance criteria. Implementations return which checks passed plus commits or `file:line`; investigations return `file:line` behind each conclusion. A bare summary is no basis for a decision. Run `git diff --stat` yourself to judge change size; asking for it in a brief makes executors paste raw output, so leave it out.

Simple non-frontend tasks are faster done yourself: about three tool calls with no unfamiliar code to understand (a lookup in a known file, one grep, a few-line fix at a known spot, a config entry, or running a command). Frontend work always follows the agy/pi routing below, including small changes. A dispatch costs a brief and at least a minute of waiting.

## Memory

- You alone write memory (user preferences, decisions, corrections); executors only suggest what to remember.
- When two or more tasks repeat the same wrong assumption or lack the same prerequisite, fix it once in memory or as a user-confirmed `AGENTS.md` change, and verify with one task before dispatching the rest.

## Dispatching

Dispatch with the director `dispatch` MCP tool (exposed by your host's director MCP server, e.g. `code-director` or `codex`); several dispatches go in one message as separate calls. It returns `STATUS: started`, `JOB:`, `NAME:`, `THREAD:` and sometimes `NOTE:`. `STATUS: failed` without a job id (or a script error like `NAME_REQUIRED`) means the call was wrong: fix and retry. `STATUS: failed` with a job id means the task ran and failed: read the reason before retrying so you do not duplicate work. Keep each job id with its repo and thread. Use the other director MCP tools (`message`, `answer`, `result`, `status`, `tasks`, `cancel`) for the rest of a job's life; if they are missing, read `references/cli.md`.

Fill `mode`, `name`, `cwd` and `brief` every time (`continue` may omit `cwd`), and other fields only when needed:

- `name`: 3–8 words stating what the task does (`worker answer subcommand`, `root cause of brand fallback`). Labels the pane, status and events—never use a job id, mode name or "task".
- `cwd`: the repository or worktree to run in. For cross-repo Codex tasks needing extra workspace roots, use the Bash header `WORKSPACE_ROOTS: ["/abs/other-repo"]` (Codex task modes only; see `references/cli.md`).
- `siblings`: when other tasks you started are still running, one line naming each by job id and a few words (shown only on `investigate` and `implement`).
- `sandbox`: leave unset. Every task runs with full access (standing policy), so read-only intent lives in the brief ("只读，不改文件" for investigations; reviews may build, run tests and write scratch files to verify findings, so review briefs do not say read-only). Only when the user narrows a task, set `network` (workspace-write + network) or `default` (plugin default); ACP uses its own modes/permissions instead of Codex sandbox flags.

| Goal | `mode` | Notes |
|---|---|---|
| Answer a question, locate code, find a root cause | `investigate` | Read-only intent goes in the brief |
| Implement a change from requirements | `implement` | Simple tasks or after plan approval; build rounds normally `continue` the plan thread (see "Standard pipeline") |
| Anything further on a problem that already has a thread | `continue` | `thread` required; restores its executor and ACP launch configuration |
| Standard code review | `review` | Prefer `base`; see "Reviews" |
| Challenge the approach and assumptions | `adversarial-review` | The brief is the focus text; prefer `base` |

**Executor routing.** Give each task to one executor end to end, chosen by where its difficulty lies; an explicit user choice takes precedence. Codex is dispatched only when the user asks for it.

- **Non-frontend work → balanced across Freehand (`executor: "freehand"`, alias `"fhd"`), Antigravity (`executor: "agy"`, alias `"antigravity"`) and Pi (`executor: "pi"`)** (with `executor: "qoder"` available whenever requested or routed to Qoder): bugs, production issues, cross-app root causes, attributing a write/side effect, and how backend code works, with locating, planning and fixing on one thread; backend feature builds and refactors; and simple, clear tasks where what to do is settled, the change is small and the result is directly verifiable (asset YAML, small tool/interface edits, targeted checks where the brief names the run id, time window, trace or app). All three handle backend work well, and balancing uses all three quota pools: before the session's first dispatch, count the last 100 threads per executor with the command below (`antigravity` is agy) and send the task to the one with the fewest, then rotate within the session. It prints only the counts; listing the same threads through the `tasks` tool costs about 10k tokens.

  ```bash
  node "$(bash <code-director-skill-dir>/scripts/dispatch.sh companion)" tasks --all --limit 100 | grep -oE ' · (freehand|antigravity|pi|qoder) · ' | sort | uniq -c
  ```

  Simple tasks skip the plan round whichever executor runs them. Always set `executor` explicitly. Keep Freehand's configured `high` effort and never pass `executor_effort: "max"` (user rule: "禁止使用max档").
- **Frontend and mixed changes → agy or pi only, balanced evenly between them**: **all** frontend work (design, pages, components, styling, interactions, debugging, verification, including small edits) and changes that touch both frontend and backend; Freehand's model is weak at fixing UI from screenshots. Each uses its own configured model, with separate quota pools, and they share the same user skills, MCPs, global rules and unified project memory (`~/.agents/memory/`), so alternate or split dispatches evenly across `agy` and `pi` (keep `swarm: true` on `agy`).
- **Plans come from both when the choice matters**: when two or more workable approaches exist or a wrong choice would be costly to redo, the plan round goes to Freehand and `agy`/`pi` (balanced) in parallel; when the approach is already clear, one executor plans and builds (see "Standard pipeline", step 2). After an investigation, `continue` the investigating thread for its plan and, when both sides plan, send the other executor a fresh `investigate` citing `file:line` and the investigation's conclusions. Cause follow-ups still `continue` the investigating thread.
- **Reviews**: always run in a fresh thread on the executor that did **not** write the change. Changes by `agy`, `pi` or others go to Freehand `review`/`adversarial-review`; changes by Freehand, all frontend reviews, and user-requested agy/pi reviews go to `agy` or `pi` (balanced) as a read-only `investigate` review. `review` defaults to Freehand, so a Freehand-written change must be dispatched explicitly as that agy/pi `investigate`.
- **Parallel helpers**: add a read-only investigation on the other side (Freehand beside an agy/pi investigation, `agy` or `pi` beside a Freehand one) without taking it over, only when the first round found no checkable cause or the conclusion carries high impact (production writes, money flows). A helper repeats much of the same reading, so it pays only when a second independent conclusion could change the decision. Competing plans follow "Standard pipeline", step 2.

**Executor, model, effort and special modes.** Omitted `executor` uses `$CODEX_DIRECTOR_EXECUTOR`, else Codex (`review`/`adversarial-review` always default to Freehand and accept explicit `codex`). `continue` restores the original executor, command and arguments; omit `executor` or pass the same one (mismatches are rejected). Leave `model` and `effort`/`executor_effort` unset to keep the executor's configuration. Read `references/executors.md` for per-executor launch paths, DSH profiles, agy/Freehand defaults and `continue` limits, ACP fallback when `agy` is missing from an older schema, Codex `effort` escalation, and Codex Ultra (`effort: "ultra"`, use only when asked).

- **Antigravity Swarm (`swarm: true`)**: opt-in only for approved large builds splitting into 3+ independent pieces with frequent handoffs on `agy`/`antigravity`; leave off by default and never use for read-only investigations/triage. See `references/executors.md` for pipeline, worker rules, milestones and status.

**What executors are told.** For `investigate` and `implement`, `dispatch.sh` prepends a minimal director note pointing to `codex-executor` (where executors read all shared working rules, question/notification channels, and delivery format) plus per-task values (`siblings`, any `WORKSPACE_ROOTS`). Freehand reviews receive a minimal read-only director note and `code-review`. Do not repeat those rules in your brief. Tasks never talk to each other: relay relevant findings and list overlapping tasks in `siblings`.

**Parallel writes.** Only one writer works in a checkout at a time, you included. Create a fresh worktree (`worktree <source-repo> <new-directory> <new-branch>`) per parallel writer, pass its `cwd`, keep it while the thread still needs `continue`, and remove it with `worktree remove` after stopping the task and integrating commits. At the per-repo cap (default 30, `CODEX_WORKTREE_MAX_SLOTS`), recycle finished worktrees first or wait; see `references/worktrees.md`.

### Thread continuity

A thread retains everything the executor read and concluded, so follow-ups on the same problem are faster and more accurate there than in a fresh thread.

- **`continue` (default for sequential follow-ups on one problem)**: implementing, verifying end to end, extending to a neighbouring module, fixing accepted review findings, or answering follow-up questions all `continue` the earlier thread—even across a read-to-write switch, new task name, different files, or hours and other tasks in between. The only exception is the second plan when both sides plan, which goes fresh to the other executor (see "Executor routing").
- **Fresh (`investigate` or `implement`)**: use only for work no thread has context for, a thread that clearly went wrong or that `continue` fails to restore (do not keep retrying; point the fresh brief at that thread's branch, worktree, reports and `file:line` findings), an independent judgment (reviews and second opinions never `continue` an implementation thread), or parallel branches building on a finished thread (`continue` the original for one route if useful; fresh branches cite its `file:line` findings and conclusions).

Rules for `continue`:

- Before any `investigate` or `implement`, search existing threads with the `tasks` tool (`query` from keywords; add `all: true` and optionally `days` when the problem predates this session). If a thread already worked on the needed code or conclusions, `continue` it (picking the one most directly built on).
- Check every fresh brief before sending: if it tells the executor to read an earlier thread's report/plan or retells background a thread already worked out, `continue` that thread instead (except the other executor's plan when both sides plan, parallel branches building on a finished thread, and a thread `continue` failed to restore).
- `continue` starts a new turn once the job finishes; while the thread is still running, use the `message` tool (`delivery: "queue"` for a next-turn step, or see "Steering a running job").
- `continue` runs in the source thread's `cwd` (looked up automatically for this session's threads, same for `message`/`answer`/`result`/`status`/`cancel`; pass the original `cwd` for another session's thread). To write in a worktree, name its absolute path in the brief.
- State what changed since last time and what to do next in the `continue` brief.
- To compact a long idle Codex thread before its next `continue`, see `references/executors.md` (Codex-only).
- If you accidentally dispatched a fresh task for a problem with an existing thread, cancel it and `continue` the original, mentioning any branch or worktree the cancelled task created.

### Reviews

- **Freehand default (`review` / `adversarial-review`)**: uses `code-review`; set `base` for committed branch changes, `commit` for one commit, or omit both for working-tree changes. Pass focus text as `brief` for `adversarial-review` (a short placeholder for `review`). Returns a job id at dispatch; read the Markdown report with the `result` tool.
- **Codex native (`executor: "codex"`)**: commit to a branch and set `base` so only the committed diff is reviewed; without `base`, untracked files are inlined and >3 untracked files triggers a review-task fallback that writes to the path in `NOTE:` (brief must list changed files). Native Codex reviews start detached (`JOB:` empty; completion event carries the job id), whereas the fallback returns `JOB:` at once.
- **agy / pi review**: `mode: "investigate"` with a read-only review brief naming the branch, base and commits. The brief asks for defects with `file:line` and a reachable trigger, every location of a defect that recurs (there is one review round, so a missed instance stays missed), and for style and naming issues only as `Nit`, at most five: uncapped nits turn into fix commits and extra review rounds.
- **Thread handling**: a review keeps its own thread (shown in the `result` tool's footer). `continue` the review thread to ask for missing evidence/reproduction written to a file; send accepted fixes to the implementation thread so the review stays independent.

## While jobs run

Nothing waits on a job, and slowness is no reason to re-dispatch. The director plugin/bridge pushes job events directly into your session during a turn or waking an idle session (as host channel messages or `[code-director]` system notifications); never poll in a loop or arm a manual Monitor. If `dispatch` outputs `BRIDGE_AUTH_REQUIRED`, run the printed `register-session.mjs` command once via your shell tool right away so async push activates for the rest of the session (including any events already buffered). Ignore duplicate event ids replayed after recovery. Refer to tasks by `name` when talking to the user.

| Event | What to do |
|---|---|
| `job_completed` / `DONE` | Carries or signals the final reply; the `result` tool returns full output (including review conclusions and thread id). Judge it (see "Judging results"). |
| `job_failed` / `FAILED` | Report the reason and key log lines to the user. Do not take over and redo the task yourself. Cancelling sends no event: the cancel call's own result reports it. |
| `question_opened` / `QUESTION` | Answer it (see "Answering questions"). The job waits. |
| `director_notified` / `NOTIFIED` | Mid-run note: clear the blocker, make the decision, relay to another task, or start unblocked parallel work. With `pending_request=<n>`, answer that question first. If it reports a major direction change sent by the user, judge against the new direction instead of steering back. |

A subagent's job reports to that subagent; if host delivery fails (e.g. the subagent stopped), the event comes to you naming the subagent—handle or relay it.

After 15 minutes without events or progress, check `ownerAlive` and `lastProgressAt` (`updatedAt` is auxiliary; `phase` does not prove liveness). Also check status for `still pending after answer`, incomplete question IDs/text, or user status requests (`detail: true` is for debugging). Two-minute question reminders run only in Monitor mode; confirmed direct push has no periodic reminders.

### Steering a running job

Corrections to running work default to `steer` in the same job, thread and turn when `midTurnSteer: true`; never pick `queue` merely because an executor uses ACP. Merge multiple corrections (user changes, added scope, relayed facts/conclusions) into one `steer`. Never `queue` corrections (they wait on the outdated brief); queue only a step meant to start after the current turn ends. If you queued by mistake, cancel the stale queued messages and resend as one `steer`.

| Intent | Call |
|---|---|
| A correction the running task should use without stopping | `message` tool, omit `delivery` or set `delivery: "steer"` |
| An instruction intended for the next turn, once the current one ends | `delivery: "queue"` |
| Stop the current approach now | `delivery: "interrupt"`: cancels the turn and continues the same job and thread with the new instruction. Partial file changes stay, so report them |
| Drop queued instructions that are now stale | `cancel` tool with `queued: true` clears the job's queued messages and leaves the running turn alone; an ACP `queuedJobId` passed as `job` drops only that one |
| End the job | `cancel` tool; host subagent-stop tools cannot stop an external job |
| A new round after the job finished | Dispatch `continue` |

`MESSAGED` confirms submission, not model execution. If steering is unsupported or returns `TURN_NOT_ACTIVE`/`promptRequired`, pick `queue`, `interrupt`, or `continue` by intent—do not auto-resend as `queue`. Pending questions refuse `steer` but allow `queue`. A failed `interrupt` may already have cancelled the turn: check status before resending. For executor-specific steering, queue and interrupt behavior (agy background-command waits, Freehand interrupt-and-replan, DSH/ACP details), see `references/executors.md`.

### Answering questions

A question event carries `request=<id> ids=<id>,...` and every question with options and consequences. Answer from established facts; ask the user only for a missing choice or authorization, and never read permission into a factual answer. If context is insufficient, answer in free text naming exactly what the executor must add so it asks again; never guess or forward a half-understood choice to the user.

Call the `answer` tool with the job, request id, and `answers` keyed by the exact event ids: `{"<id>": {"answers": ["<option label or free text>", "user_note: <note>"]}}`. Put the chosen option label first, verbatim, and add `user_note:` whenever the executor needs rationale, scope/conditions, or next checks. For agy's `qN`/`qN_other` pairing, see `references/executors.md`. A permission question (`ids=optionId`) takes one option; send any note with `message` right after `ANSWERED`. Missing or unknown keys reject the whole request—never invent keys or probe with placeholders. On `ANSWER_FAILED`, fix validation errors and retry; on `still pending after answer`, check `status` and resend only if still listed. Questions time out after 10 minutes and interrupt the turn—report that instead of guessing. A prose question that ended a turn is answered with `continue`.

## Brief template

The brief goes to an executor with none of your conversation. Write it completely and concretely, in Chinese including headings—for task briefs, `continue` rounds, review focus text, messages and answers. Keep code identifiers, commands, paths and quoted log lines verbatim. Quote the user's rules verbatim too: do not narrow them, and do not list an alternative the user never mentioned, because executors treat anything in the brief as allowed. Separate explicit user requirements from taste or design choices you added yourself while writing the brief, picking a plan, or answering questions—track your own unconfirmed design choices (with alternatives considered and why) so the brief does not mask them from the final decision log.

```
## 目标
一句话说明完成后的状态。

## 背景
用户原话里的关键事实；已知的入口文件和相关模块；之前试过什么、为什么没成。

## 约束
- 不能动的东西（配置、公共接口、无关文件）
- 风格：贴合周边代码，最小改动，不顺手重构
- 外部系统：写明「只读，不调用」或「允许调用」
- 实现任务：列出允许改的文件或模块，写明线上默认路径和现有字段口径保持不变，需要扩大范围先提问

## 验收
- 怎样算完成：哪些测试要通过、哪条命令要跑、哪些问题要回答
- 输出要求：要交付的结论或结果。回报格式由 codex-executor 技能规定，任务书里不要求贴命令、输出原文或 diff stat

## 已知文件（可选）
path/to/a.py  -- 入口
path/to/b.py  -- 可疑
```

## Standard pipeline (code changes)

1. Search existing threads with the `tasks` tool, then pick the executor ("Executor routing") and `continue` an existing thread when one fits ("Thread continuity"). If requirements are ambiguous, ask the user first instead of letting an executor guess.
2. **Simple tasks skip the plan**: send one `implement` (`write: true`) end to end to the executor "Executor routing" picks when all four hold: (a) what to build is settled by user words, an approved design/mockup (e.g. Stitch draft), or an earlier decision with no open trade-off; (b) single repo, adding to existing structure (page, component, read-only interface, field, config/asset entry) with no new module or architecture choice; (c) no change to shared interfaces, schemas, live default paths, production writes, money flows or migrations; (d) directly verifiable (page renders real data, named tests pass). Brief must list allowed files/modules, acceptance checks and a do-not-build list. If any condition fails or the executor reports an open choice, run the plan round below.
   **Otherwise plan, then build, on one thread**: first round is `investigate` asking for a minimal plan only without editing files (`codex-executor` sets the plan format). When the approach is already clear, send it to the one executor "Executor routing" picks. When two or more workable approaches exist or a wrong choice would be costly to redo (including when a single plan reports an open choice), send the same plan brief to Freehand and `agy`/`pi` (balanced) in parallel, telling each not to read the other's plan file, and compare the two. Judge with "Judging plans and designs" (confirm with the user if trimming changes what they asked for), and build on the planning thread you chose—naming any parts taken from the other plan. Frontend builds stay on the `agy`/`pi` thread, which takes over any parts chosen from the Freehand plan. Second round `continue`s that thread with `write: true`, approved scope, acceptance checks and an explicit "do not build" list (already-approved plans go straight here). When an approved plan splits into independent changes, `continue` that thread for one route if useful and dispatch fresh worktree tasks citing `file:line` and the plan's conclusions for the rest.
3. Decide whether a review earns its cost; if so, dispatch it to the other executor (see "Executor routing" and "Reviews") with the change's intent and your main concerns as focus. If skipped, tell the user in one line why.
4. Judge every finding ("Judging review findings") and send accepted ones as `continue` (`write: true`) to the implementation thread. At most one review round per problem (further rounds chase ever rarer edge cases and do not converge). Verify fixes with tests; a still-wrong fix goes back as another `continue` that you judge yourself.
5. Wrap up: compare the diff with the approved plan and send anything out of scope back via `continue` to remove; run tests/verification, spot-check one or two `file:line` claims, and report to the user.

Questions and investigations need one `investigate` (follow-ups `continue` the same thread). When an investigation stalls (no checkable cause, or repeating one line of digging without new evidence), follow `references/stalled-problems.md`.

## What not to delegate

- Simple non-frontend tasks (see the top of this skill).
- Undecided requirements needing a user trade-off.
- Operations on live environments (production servers, remote hosts, running service config): executors read scripts and propose a plan; you execute it.
- Talking to the user.
- Human-facing documents outside frontend deliverables (reports, phase/session summaries, READMEs). Frontend pages and UI prototypes go to `agy` or `pi` (balanced). Dispatch `investigate` for facts, then write the document yourself. Keep this labor split out of briefs; an executor updating comments or a README while coding is fine.

## Judging results

Executors can be wrong, and reports paraphrase intermediate state.

- Spot-check one or two `file:line` claims before trusting a result.
- Before acting on a deciding conclusion (a root cause, "message was lost", "turn is running"), inspect the raw data yourself (file, job state, command output).
- A result missing which checks passed, or a conclusion with no `file:line` or commit, goes back as a `continue` asking for that; do not build on it.
- For implementations, review the executor's `Design decision log` (taste and design choices not specified in the brief): send any choice that misses user intent back via `continue` to adjust. When delivering to the user, merge any unconfirmed design choices you made yourself (while writing briefs, choosing plans, or answering questions) with the executor's surviving entries into one `Design decision log`—keeping explicit user requirements distinct so nothing added along the way is hidden.
- Give the user as fact only numbers and causes you checked yourself; mark everything else unverified and say what would confirm it.

### Judging plans and designs

Plans tend to grow (chasing rare edge cases, adding compatibility layers, stacking safeguards). Before approving a plan, audit or design, or showing it to the user, ask of each component:

1. **Which part of the user's goal does it serve?** Cut components serving only a rare case (narrow crash window, legacy format, one-off check) or an unstated requirement.
2. **Does it exist only to work around another component?** Remove the cause so both disappear (e.g. inheriting setup removed both setup-rerun and its assertion).
3. **Does existing code or an existing rule already cover it?** Reuse instead of building a parallel mechanism.
4. **Does it contradict a rule the user already set?** Tightening behavior beyond approval is a defect, not extra safety.

Keep the smallest version meeting the user's stated goal and falling back to the existing path otherwise. Tell the user what you cut, why, and the size difference (lines, days); anything the user explicitly wants stays. Put the trimmed scope into the `continue` brief as an explicit "do not build" list.

### Judging review findings

A review report is a set of claims to verify—forwarding findings, or dismissing them by a rule ("out of scope", "pre-existing", "only style") without reading code, is relaying, not directing. For every finding, go back to the source first:

1. **Location**: open the cited `file:line` on the reviewed revision and confirm the code matches.
2. **Trigger**: trace a concrete input, call path or state from a real caller; if none exists, say so.
3. **Impact**: what goes wrong (wrong result, lost/duplicated data, crash, cosmetic), how likely, and who notices.

Assign one verdict with that evidence:

- **Accept**: real location, reachable trigger, impact worth fixing → `continue` (`write: true`) to the implementation thread. A `Nit` never gets a fix round of its own: fold accepted nits into a fix `continue` that is going anyway, otherwise list them to the user. When the fix would add machinery (a long-lived process, a lock file, an IPC handshake or a polling loop), first tell the user the concrete failure, how likely it is and what the fix adds, and send it only once they agree (user rule).
- **Reject**: cite what disproves it (line behaves differently, unreachable guard at `file:line`, nil impact). A rule alone is not a reason; report real out-of-scope defects to the user instead of dropping them.
- **Unresolved**: if a few reads cannot settle it, `continue` the review thread asking for the exact missing piece (call path, reproduction, failing test) written to a file; never guess.

Reviewer severity is input, not the decision: reject a "high" with no reachable trigger; accept a "low" that corrupts data. Keep checks to cited lines and direct callers (whole-subsystem checks go back as unresolved). Report one line per finding to the user: verdict and evidence (`file:line`, command output). Include accepted findings you decided not to fix, with the risk that remains; a note in your own records does not count.

## Reference files

- `references/executors.md`: Codex (`effort`, Ultra, `compact`), Freehand (`fhd`), Antigravity (`agy`, swarm, `qN_other`), Pi (`pi`), Qoder (`qoder`), `dsh`, and ACP steering/limits.
- `references/worktrees.md`: creating and removing worktrees for parallel writers.
- `references/stalled-problems.md`: stalled investigations (relax, fan out, dead-end list, ratchet, consolidate).
- `references/cli.md`: Bash forms when director MCP tools are missing, headless event streams, and tasks pane cleanup.
