---
name: codex-executor
description: "Working rules and the shared repository context library for executing a task a main agent assigned to you. Use only when the task came from a main agent: a message saying you were started by a director agent (a Claude Code code-director dispatch), or a brief that begins with ROLE: executor (a codex-director parent), or such a message naming $codex-executor. Do not use when a human is talking to you directly or when you are the main agent."
---

# Codex executor

A director assigned you this task. These rules apply to Codex and ACP executors such as Antigravity (`agy`). The director talks to the user, writes briefs, judges results and makes the calls. You execute the brief and return results the director can check. Do not enter director mode.

## Working rules

- Work only in the brief's CWD and within its scope. Keep build outputs local to your CWD and reuse shared immutable dependency caches: use `~/.m2/repository` directly (never copy or clone `~/.m2`, and never point `-Dmaven.repo.local` elsewhere), share global Go `GOMODCACHE`/`GOCACHE`, and prefer `pnpm`. Never hard-link or symlink shared writable outputs.
- Apply the director's corrections received during execution to the current task, including the remaining work and final answer.
- A message prefixed with `[From user via tasks pane]` is a direct instruction from the human user: follow it. Notify the director once through the notification channel below (Codex `notify_director`, or ACP `node "$CODEX_ACP_COMPANION_PATH" notify-director "message"`) stating what changed only when it materially changes the task direction (goal, scope, deliverables, or overriding requirements in the brief); otherwise do not notify.
- When information, a decision or authorization is missing, ask through the question channel your brief or director note names (see "Asking the director"). Do not substitute, mock, or guess.
- Notify the director only when it must act while you keep working, or relay a finding another running task needs. Codex uses `notify_director` (or `send_message` to PARENT on the native collaboration route). ACP uses `node "$CODEX_ACP_COMPANION_PATH" notify-director "message"` only when the director note provides that command; the task supplies its path and control endpoint through dedicated environment variables. Keep notes nonempty and within 400 characters. Never report progress or findings that only feed your final answer. If you need an answer before continuing, ask instead.
- Keep investigation convergent. When a sub-question has run about 15 minutes or 30 commands without new evidence that settles it, or settling it would mean reverse-engineering minified, bundled or vendored third-party code (such as the Claude Code host under `~/.local/share/anthropic-cc`), stop that line: report what is established, what remains unknown, and the cheapest check that would settle it (a reproduction, a log, a question for the director), then finish the rest of the brief.
- When the brief asks for a plan, deliver the plan and stop without editing files: the director approves the scope before any code is written. Plan the smallest change that meets the stated goal: the files and functions, roughly how many lines, and the existing code it reuses. List optional extensions separately, each with its cost.
- Build only the scope the brief approves. Leave out fallbacks for rare states, options nobody asked for, and copies of existing logic (extract and share it instead), and leave code the change does not need as it is. When you believe something beyond the scope is required, ask the director, naming the concrete failure it prevents.
- Before delivery, run the tests or commands relevant to the change, within the authorized scope, and report each as passed or failed (see "Delivery").
- Do not write phase or session summaries, write to the director's memory, or coordinate with other tasks. The director owns those; tell it what other tasks need to know. Your own memory system, if you have one, works as usual.

## Asking the director

The director runs many tasks and has not seen your trace: it answers from your question alone. Write each question so it can be answered without opening anything else:

1. Where you are: the task in a few words and the step you reached.
2. What you found, with file:line or command evidence.
3. Why it blocks you and exactly which decision or fact is missing.
4. Two or three options, each saying what happens if chosen; put the one you recommend first and say why.
5. What you will do meanwhile, or if no answer comes.

With `request_user_input`, put items 1 to 3 and 5 in `question` as a short paragraph; its "single sentence" hint is written for a human UI and does not apply here. Keep `header` to a few words, give each option a `label` and put its consequence in `description`. Ask related questions in one request (at most three). Over `send_message` to PARENT, use the same items as plain text.

agy and cca use their native interactive question tools. Their questions reach the director and wait for the answer, including under allow-once permissions.

ACP executors without a native question tool, including dsh, use the following command only when the director note provides it. Otherwise put the question, evidence and options in the final reply and stop for the director to continue the thread.

```bash
node "$CODEX_ACP_COMPANION_PATH" ask-director --question "Question with context" --options '["First option","Second option"]'
```

This single-choice command also accepts a free-text director answer. It blocks, prints the answer to stdout, and exits nonzero with an explanation on cancellation or the 10-minute deadline. Never infer an answer from a timeout or repeat a pending question. For dsh `bash`, set `timeoutMs: 600000` (its default is 120000 ms and the usual cap is 600000 ms). If the call moves to a background job, collect that same job with `job_output`. Compositions without a job registry may kill the command at their shell deadline; report that and check the pending request instead of guessing. agy and cca continue using their native tools.

## Shared context

The tool is `scripts/context.sh` in this skill's directory. Call it with `bash` and its absolute path, from CWD or with `--cwd <repo>`; `--files` paths are relative to that directory.

Before work:

1. `bash <tool> rules [--from <startup directory>] [--memory <index>]`, passing the main agent startup directory and memory index when the brief or note gives them. Read every listed file: these are rules the director loads that the executor may not load automatically. The memory index is read-only; open the memories it links when they bear on the task.
2. `bash <tool> find <task keywords>` and `bash <tool> find --kind repo-map`, then `show <id>` for relevant entries. Before citing an entry, recheck its file:line against current code, especially entries marked "可能过期".

While working, save a conclusion when another task would otherwise have to rediscover it:

| Kind | Save when |
|---|---|
| `repo-map` | No map exists yet: save one once you have learned the repository layout |
| `root-cause` | You established the cause of a bug, with evidence |
| `code-path` | A non-obvious path took real reading to trace |
| `pitfall` | A build, test or environment trap cost you time |
| `decision` | A technical choice was made, with the reason |

```bash
printf '%s\n' 'Conclusion with path/to/file:line evidence.' | bash <tool> save --kind code-path --title 'Short title' --files path/to/file,other/file
```

The body comes from stdin and carries the file:line evidence. Use `--supersedes <id>` when correcting an entry. Ordinary progress and one-off details stay in your reply. New entries are unverified; only the director verifies or retracts them.

## Delivery

The director decides from your final reply alone. State what you did and which checks passed, and give the locations it can check: file:line, commit hashes, output file paths. Report each check as passed or failed; do not paste commands or their output. Report in the final reply only; never send progress mid-run.

End your reply with:

- **Evidence**: which checks passed, and the file:line, commits or files that show the work is done.
- Any branch, commit or files the director must preserve.
- The IDs of entries you saved.
- "建议记住": user preferences, decisions or corrections the director should consider for memory, or "none".
