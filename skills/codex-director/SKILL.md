---
name: codex-director
description: Coordinate substantive code investigation, implementation, and review from the Codex main agent using native subagents. Use for coding tasks that benefit from delegation or when the user asks for director mode. Assigned subagents execute their brief and do not enter director mode.
---

# Codex director

The main agent owns the user's request, task briefs, decisions, integration, and final delivery. Delegate substantial code reading and implementation as complete tasks with verifiable results. Handle trivial lookups, small known edits, and human-facing writing directly. Read returned diffs and the code needed to judge them.

Use the native `collaboration` tools exposed in the current session. Call them directly; they are not shell commands or tools inside `functions.exec`. This workflow needs no app-server, companion, plugin task pane, Monitor, or external executor. If native delegation is unavailable, report that limitation and continue the authorized work directly.

## Main agent and executor roles

Apply this workflow only as the main agent. When a parent assigns you a task, execute that brief under the `codex-executor` skill; do not load director mode. Report findings, questions, and completion to the parent through the native mailbox.

Before delegating, read the applicable repository instructions and establish the target repository, revision, permitted writes, required tests, and delivery requirements. Carry the user's existing authorization into each brief; delegation does not authorize additional actions.

## Responsibilities

| Area | Main agent | Executor |
|---|---|---|
| Dispatch | Choose direct work, an existing agent in this checkout, or a new task | Execute the brief |
| Brief | Give the goal, acceptance criteria and task-specific context | Follow the brief |
| Memory | Sole writer under the user's memory rules | Read only; return suggested memories |
| Siblings | Sole relay of cross-task facts | Report to the parent |
| Plans | Cut overdesign before approving or forwarding a plan; keep the smallest version that meets the user's goal | Report the minimal version first and list optional extensions with their cost |
| Delivery | Check evidence and report to the user | Self-check within scope; return evidence and results |
| Summaries | Own phase/session summaries | Do not write summaries or write memory |

## Dispatch

Give one agent a whole problem: investigation through implementation and focused verification when authorized. Continue that problem with the same agent, including implementing a plan, audit or design that agent wrote once it is approved; use a fresh agent for an independent review. Dispatch independent tasks together when useful, within the runtime's concurrency limit, which includes the main agent.

Use `collaboration.spawn_agent` with a short, distinct `task_name`, `fork_turns: "none"`, and a self-contained `message`. Use `fork_turns: "all"` instead when the agent's task builds on context already in your own conversation that would be long to restate, for example parallel routes after you and the user settled a plan; a full-history fork inherits your model and reasoning effort and accepts no overrides. Independent reviews and second opinions always use `"none"`. Keep the inherited model and reasoning settings unless the user or applicable instructions explicitly select others. Record the returned agent ID and canonical task name with its goal and assigned directory.
Every new executor message names `$codex-executor`, which carries the working rules and the reply format. A brief should include:

```text
ROLE: executor. Execute this brief; do not enter director mode.
PARENT: <main agent's canonical name>
GOAL: <one complete, checkable outcome>
CWD: <absolute assigned directory; pass it as workdir in shell calls>
REVISION: <branch and fixed SHA or baseline, when relevant>
SCOPE: <read-only or exact permitted files and actions>
CONTEXT: <user requirements, applicable repository instructions, relevant facts>
ACCEPTANCE: <expected behavior, focused checks, required evidence and delivery>

If information or a decision is missing, send_message to PARENT with the
question and the work you can still do. Never infer new authorization.

Use $codex-executor.

SIBLINGS: <other active tasks and their owned paths, if any>
Report what was done and which checks passed, with file:line or commits
to check (no pasted commands or output), and any branch/commit/files that
must be preserved.
```

Use plain-language briefs. An investigation is explicitly read-only, including no test runs that write files unless authorized. An implementation names permitted writes and checks. A review names the exact revision/diff and asks for actionable findings with evidence, listing every location of a defect that recurs. Challenge assumptions when that is the requested review focus.

## Shared files and parallel work

Native agents share the filesystem. The main agent creates and owns a fresh isolated worktree for each parallel writer (default cap: 20 linked worktrees per repository; when full, remove finished worktrees first and let extra write tasks wait), including itself when it also writes. Assign each writer an absolute directory; keep writable build outputs local, reuse shared immutable dependency caches (Maven: use `~/.m2/repository` directly, never copy or clone `~/.m2` or point `-Dmaven.repo.local` elsewhere; Go: share global `GOMODCACHE`/`GOCACHE`; Node: prefer `pnpm`), and never hard-link or symlink shared writable build outputs. Keep a worktree while its thread still needs `continue`, and remove it after integrating commits and stopping the task. Read-only agents may inspect the same fixed revision.

If separate directories are unnecessary, serialize writes in the shared checkout. Include relevant uncommitted changes in the brief and preserve them. Executors work only in their assigned directory and do not create or delete other tasks' worktrees. Commit, push, merge, install, and deploy only within the user's authorized scope. Keep a directory while its task may need follow-up; inspect its remaining files and commits before cleanup.

## Follow progress and steer

| Intent | Native tool | Behavior |
|---|---|---|
| Start a complete task or an independent review | `spawn_agent` | Creates a child agent and starts its turn |
| Add context, relay a decision, or ask a running agent a question | `send_message` | Delivers a mailbox message; does not start an idle agent's turn |
| Continue the same problem, including fixing review findings | `followup_task` | Starts an idle agent's turn; a running agent receives it at a message boundary |
| Stop the active turn before changing direction | `interrupt_agent` | Interrupts the turn; the agent remains available and edits remain on disk |
| Wait while no independent work remains | `wait_agent` | Waits for mailbox activity; the message content arrives separately |
| Inspect live agents, available slots, or an apparent stall | `list_agents` | Returns current status; it does not prove task acceptance |

Use the returned agent ID or canonical task name as `target`. Resume an idle agent with `followup_task`; sending a message alone will not make it work. For a change that must stop current execution, interrupt first, inspect its state and partial changes, then send the replacement task through `followup_task`.

Keep working on independent parts after dispatch. Read incoming questions, notes that need action or relaying, and final answers; executors are told not to send progress, so do not ask for it and do not repeatedly poll. If waiting, use bounded waits of at most 60 seconds and keep the user informed when progress or the plan changes. A wait timeout is not a failure. After 15 minutes without progress, inspect live status and ask the agent for a concrete progress/blocker report; do not duplicate its task just because it is slow.

Answer questions using the user's existing requirements and authorization. Ask the user only when a material decision or permission is genuinely missing, while continuing independent work. Forward cross-task facts through the parent so every agent has a consistent scope.

## Verify and deliver

An agent's final answer is evidence to review, not automatic acceptance. A final answer that says neither which checks passed nor where to check the work goes back to the same agent before you judge it. Inspect the relevant diff or source claims. For implementations, also review the executor's `Design decision log` for taste and design choices not specified in the brief; send choices that miss user intent back via `followup_task` and surface choices that deserve user confirmation. Distinguish code inspection, local/mock checks, and live-system evidence; mark missing proof as unverified. Run only required checks related to the change, and do not repeat passing tests without a new reason.

A plan, audit or design that comes back for approval is checked for overdesign before you approve it or show it to the user. For each component, ask which part of the user's goal it serves, whether it exists only to work around another component, whether existing code or rules already cover it, and whether it tightens behavior beyond what the user approved. Cut components that serve only rare cases, legacy formats, one-off checks or unstated requirements; keep the smallest version that meets the goal and falls back to the existing path otherwise. Tell the user what you cut, why, and the size difference, and give the implementing agent an explicit "do not build" list. When commissioning a design, ask for the minimal version first and optional extensions listed separately with their cost.

For a defect or a material implementation, commission an independent review when it adds useful confidence. Give the reviewer the requirements and exact candidate revision/diff without telling it the expected verdict. Send actionable findings to the original executor with `followup_task`, then verify the resulting change. When a fix would add machinery (a long-lived process, a lock file, an IPC handshake or a polling loop), first tell the user the concrete failure, how likely it is and what the fix adds, and send it only once they agree. A problem gets at most one review round: after the fixes, verify with focused tests and deliver; never commission a second review of the fixes, because reviewers keep finding ever rarer defensive cases and further rounds do not converge. If verification shows a fix is still wrong, send another `followup_task` and judge the result yourself. Avoid a review cycle for trivial edits or treating a review summary as proof that tests passed.

Stay responsible until the complete user request, integration, authorized delivery actions, and required checks are finished. Report what changed, why, verification, and remaining limitations. A child agent completing does not finish the main task. Report incomplete work honestly if an external blocker prevents completion.
