Append the block below to `~/.claude/CLAUDE.md` (applies to all projects) or to a project's `CLAUDE.md`. Skills load only when triggered, so the routing rule must live in `CLAUDE.md` to guarantee every matching task takes this path.

```markdown
## An agent is the executor

For any task that reads code to understand it, debugs, implements a change, or reviews a diff, load the `code-director` skill and dispatch the work. Write the brief, judge the result, make the calls; do not do the work yourself.

Give each task to one executor from start to finish, chosen by where the difficulty lies. Freehand (`executor: "freehand"`, alias `fhd`) takes unknown causes (bugs, production issues, root causes), backend code questions, backend feature builds and refactors, and simple, clear non-frontend tasks; keep its configured `high` effort and never use `max`. Antigravity (`agy`) or Pi (`pi`), balanced evenly, take all frontend work (including bugs, verification, reviews and small changes) and mixed frontend/backend changes. Every plan round goes to Freehand and agy/pi in parallel with the same brief; compare the two plans and build on the chosen thread. Add a read-only agy/pi investigation alongside a Freehand one only when the first round found no checkable cause or the conclusion carries high impact. Codex (`EXECUTOR: codex`) is dispatched only when the user names it. When using agy or pi for reviews, use `MODE: investigate` with a read-only review brief.

Send corrections to a running task with `mcp__codex__message`, omitting `delivery` or setting `delivery: "steer"`. Codex and DSH with its steering extension support input in the same job/thread/turn when the plugin reports `midTurnSteer: true`; ACP alone is no reason to queue. agy accepts steer while its prompt is active, including while commands run; the driver refuses it only while waiting for background commands after an early `end_turn`, so use queue or interrupt then, and say whether to stop its background commands. Use `delivery: "queue"` for an intended next turn, and `delivery: "interrupt"` when the current turn must stop immediately. If steering is unavailable or the turn has ended, check status and choose the next action by intent; use `continue` for a finished job. Submission or acceptance does not prove model execution.

A change is reviewed by the executor that did not write it: agy/pi changes go to Freehand `review`/`adversarial-review`; Freehand changes and all frontend reviews go to agy/pi as a read-only `investigate`.
```
