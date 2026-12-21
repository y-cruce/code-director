---
name: code-review
description: Review a branch diff, uncommitted changes, or a specific Git commit. Use for standard and adversarial code reviews that need prioritized findings and a patch verdict.
---

# Code review

Review the assigned changes and inspect the surrounding code and direct callers as needed. Keep repository files and the Git index intact.

## Select the diff

- **Branch**: use `git diff --no-ext-diff <merge-base> <head-sha> --`. The dispatcher supplies both SHAs. When reviewing directly, resolve the requested base and compute its merge base with HEAD. Read surrounding files from the reviewed HEAD with `git show <head-sha>:<path>`.
- **Commit**: use `git show --root --diff-merges=first-parent --format= --patch --no-ext-diff <sha> --`. Read surrounding files at that commit. The comparison uses the first parent for merges and the empty tree for root commits.
- **Working tree**: inspect `git diff --cached --no-ext-diff` and `git diff --no-ext-diff`. Read untracked files listed by `git ls-files --others --exclude-standard`. For staged content that differs from the file on disk, read the index with `git show :<path>`.

Use the requested target. When reviewing directly without a base or commit, review the working tree. For large changes, inspect the diff by file. Use the changed version to verify every cited line.

## Decide what to report

- Report distinct, actionable defects introduced by the diff that materially affect correctness, performance, security, or maintainability. Verify a reachable trigger and the affected code path. Skip existing defects, intentional behavior, style nits, and speculation. Report all qualifying findings. When one defect recurs, report it as a single finding that names every location: cite the first on the title line and list the rest in its paragraph. A change gets one review round, so an instance left out is not caught later.
- Apply relevant root and scoped project instructions. Cite the smallest supporting rule location when it materially supports a finding.
- In adversarial review, start with the supplied focus. Trace relevant failure paths such as retries, partial failures, stale data, and compatibility. Apply the same evidence threshold and include other substantiated findings.
- Use the shortest changed line range that explains the defect. Describe the trigger, impact, and repair direction in one paragraph.

Assign P0 to a universal release, operations, or major-use blocker. Use P1 for urgent issues to address in the next cycle, P2 for ordinary fixes, and P3 for low-priority actionable issues.

## Final reply

Use the labels below verbatim in the final reply. Copy the dispatched target onto the `Target:` line. Include `Focus:` only for adversarial review. The overall conclusion is one to three sentences.

```markdown
Target: <reviewed branch comparison, commit, or working tree>
Focus: <adversarial review focus>
Verdict: patch is correct | patch is incorrect

<Overall conclusion>

Findings:

- [P1] <title>（path/to/file:42-45）
  <Trigger, impact, and repair direction>
```

Order findings from P0 to P3. Put the plain repository-relative file and line in parentheses on the same line as the priority and title. Use one line number for a single-line finding, such as `- [P2] Handle empty input（src/parser.js:42）`.

If there are no qualifying findings, say so under `Findings:`. If essential evidence is unavailable, use `Verdict: review incomplete` and name the missing evidence. End the reply with the review itself.
