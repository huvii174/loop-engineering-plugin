---
description: Visualize the current loop — phases, iterations, agents, success criteria progress — as mermaid diagrams and a progress table
---

# /loop-engineering:status — Loop Visualization

Read `.loop/state.json`, `.loop/goal.md`, and all `.loop/iterations/*.md`, then
render the loop's execution so a human can grasp it at a glance. If `.loop/`
doesn't exist, say so and point to `/loop-engineering:design`.

Produce, in this order:

## 1. Loop pipeline (mermaid flowchart)

A flowchart of the loop with the current position highlighted:

```mermaid
flowchart LR
    D[Design gate<br/>confidence ≥95%] --> P[Plan increment]
    P --> A[Act]
    A --> V{Verify vs<br/>success criteria}
    V -- fail --> P
    V -- pass, criteria remain --> P
    V -- all criteria met --> M[Compound memory]
    M --> E([Done])
    X([Stuck — needs human])
```

Highlight exactly one node with `style <node> fill:#f9a825,color:#000`, chosen
by `state.json.status`:

| status | node |
|---|---|
| `designed` | `D` |
| `running` | `P`, `A`, or `V` per the last iteration record's stage |
| `done` | `E` |
| `stuck`, `stopped-max-iterations`, `stopped-user` | `X` |

## 2. Iteration timeline (mermaid)

One node per completed iteration from `.loop/iterations/`, labeled
`NNNN: <one-line intent> (✓/✗)`, chained in order, so failures and retries are
visible.

## 3. Success criteria progress

A checklist table from `.loop/goal.md`: criterion | status (✅/⬜) | evidence
(file/command from the iteration that proved it). Count only items under
`## Success criteria` — never `## Open questions` or assumptions.

## 4. Agents & processes

From the `Delegated:` line of each iteration record: iteration | agent | task |
outcome. Omit this section if every record says "none".

## 5. Breaker standing

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-breaker.mjs" --json` and report
the counters as one line (iteration/budget, stagnation, frustration, consecutive
fails, criteria-flat, bookkeeping), followed by each `ADVISORY` verbatim. On
`limits-changed` or `cap-spent` it counts nothing: report its `detail` instead.
An advisory is the breaker's last warning before it fires; a dashboard that
hides it is worse than no dashboard. Reading the state is read-only, so this is
safe here.

## 6. Parallel slices (only when `.loop/parallel.json` exists)

A table from that manifest: slice | worktree | branch | brief | state file. It is
written when a run fans out across git worktrees, and it is what makes a fanned-out
run resumable after a session dies mid-flight — each slice's own `.loop/state.json`
holds its position, and this manifest is the only record of where those live.
Flag any entry whose worktree path no longer exists.

## 6b. Epic run (only when `.loop/run.json` exists)

One line from that file plus the epic's `backlog.md`: epic, mode
(hands-off/interactive), items done of total, next item in `order`, and the
gate's `nudge` count when it is non-zero — a count at the cap (loop-engine
skill) says the runner has been stopping at one position and the next stop
halts it.

## 7. One-paragraph plain summary

Where the loop stands, iterations used vs budget, and the single next action.
When parallel slices are open, the next action names which slice.

Keep the whole output compact — this is a dashboard, not a report. Do not modify
any `.loop/` files from this command; it is read-only.
