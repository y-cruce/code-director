# Stalled problems: relax, ratchet, consolidate

Use this when a problem has stalled: an investigation round came back without a cause you can check, or a job keeps repeating one line of digging without new evidence. Change the question before adding executors.

The pattern comes from the deterministic linear-time MST result (ECCC TR26-339, §1.4). Asking directly for the final result failed. A weaker target that still beat the best known bound succeeded first, then a chain of small improvements, then one final batch given the whole history; the authors verified and simplified the result. The paper does not say how its 15 agents coordinated or whether fewer would have done, so nothing here depends on the number of executors.

## 1. Relax to a checkable rung

Write the strongest target that is strictly better than what is established now and that you can check yourself by rerunning one command or reading one `file:line`. Good rungs:

- a reproduction where none existed: a script or test that fails at a measured rate (6 in parallel, a few rounds);
- a higher failure rate, or a smaller reproduction (fewer steps, one process, no external service);
- a narrower range: fewer suspect commits (bisect), fewer modules, a shorter window in the logs;
- a hypothesis eliminated by a test or log query whose result contradicts it, with `file:line`;
- a state dump at the failing point showing which value is wrong.

"Explored X", "read the code of Y" and a plausible story are not rungs. The rung is the brief's 验收. A stalled executor's report already names the cheapest check that would settle its open question (codex-executor convergence rule); start from that.

## 2. Fan out on the rung

Put several jobs on the same rung, each assigned a different hypothesis or method: bisect, log statistics, a concurrent reproduction loop, reading backwards from the failing assertion. The main line `continue`s the stalled Codex thread, which already read the code; the helpers are fresh cca jobs (fresh Codex jobs when cca is not installed), so their conclusions stay independent (agy for frontend). List the others in `siblings`, and write "只读，不改文件" unless the rung needs a scratch worktree. Every brief carries the dead-end entry IDs and a way out: if the rung cannot be reached, report what was confirmed, what is missing and what would confirm it.

## 3. Keep the dead-end list

Directions you or the user already know are fruitless are the most valuable input you can add. Save each with `context.sh save --kind pitfall --title "dead end: <direction>" --files <source files in the repository the direction concerns>`, with the evidence (the test, command or log query that disproved it) piped in on stdin as the body, then `verify <id>` (save marks it unverified). Cite the IDs in every brief on this problem, and steer (`mcp__codex__message`) any running job that drifts back into one. A hypothesis a rung eliminated joins the list.

## 4. Ratchet

When a job reports the rung reached, rerun its check yourself, then `verify` the entry the job saved (`retract` it if the check fails; save one yourself if the job saved none). A progress rung (a reproduction, a narrower range, a stronger result) moves everyone: write the next rung, strictly stronger than this one, and steer the jobs still on the old rung onto it or cancel them. An eliminated hypothesis only joins the dead-end list: steer the news to the other jobs and leave them on their own hypotheses. `continue` the thread that reached the rung when the next step builds on its context; start fresh tasks citing the verified context entry IDs when several methods should fan out from there.

If a rung stalls too, relax once more. If that also stalls, stop fanning out and bring the user what is established, the dead ends and the next candidate rung.

## 5. Consolidate

When the user asked only for the cause, stop once you have checked its evidence. Otherwise, when the cause is within reach, send one final round as the plan step of the Standard pipeline (step 2): Codex and agy in parallel, each given every entry ID from this problem and the paths of the reproduction scripts and logs, and asked independently for the root cause with evidence and the minimal fix plan, no edits. Pick one plan and build it on that thread. The reproduction from the rungs is the acceptance test: it must stop failing. Then one Codex review in a fresh thread.
