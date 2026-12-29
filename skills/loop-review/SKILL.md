---
name: loop-review
description: Review gate run after all success criteria pass and before a goal is marked done — parallel fresh-context reviewers per dimension (correctness, spec fidelity and its scope-creep check, security, test adequacy, simplification), adversarial refutation of findings, per-dimension reporting with no cross-dimension reranking, confirmed findings fed back into the loop as normal iterations. Load when the loop reaches "criteria met" or when running the review gate.
---

# Loop Review — the Review Gate

`loop-verifier` answers exactly one question per iteration: *does this increment
satisfy its `Done when:` line?* A goal can pass every criterion and still ship
injectable SQL — no criterion said otherwise. The review gate closes that gap:
**once per goal**, on the goal's accumulated diff, after the last criterion is
verifier-APPROVED and **before `status: "done"` is written**. `done` is not a
loop state until the gate clears. Self-contained: every reviewer is defined
here — no external plugins assumed.

## Step 1 — Scope the surface

Build the goal's accumulated diff: files created/changed across all iterations
(from the iteration records' file lists; `git diff` when the work is committed).
Reviews read the real files, not the records' summaries.

## Step 2 — Select dimensions (rules, not vibes; cap 5)

| Dimension | Runs when | Detection |
|---|---|---|
| **Correctness & maintainability** | always | — |
| **Spec fidelity** | tier ≥ `small` and `.loop/prompt.md` exists | — |
| **Security** | diff touches a trust boundary | grep the diff for: auth/session/token/crypto, input parsing (query/body/params/deserialize), `exec`/`spawn`/shell, file paths from input, network calls, SQL/query building, env/secrets access |
| **Test adequacy** | the goal changed behavior (new/changed logic, not pure docs/config) | any non-test source file changed |
| **Simplification** | diff > ~300 lines or > 5 files | line/file count |

The goal's **tier** caps the gate (routing table in the loop-engine skill):
`trivial` runs correctness only; `small` adds spec fidelity and
security-if-triggered; `medium`/`large` run all triggered dimensions, and
`large` always includes simplification. **Precedence: the tier cap wins over a dimension's trigger** —
a `small` goal whose diff changes behavior still skips test-adequacy. That is a
deliberate cost call, not an oversight; when it feels wrong for a specific goal,
the fix is re-tiering the goal (round up), never silently running the extra
dimension. Every trigger excluded by the cap is named in the iteration record.
When test adequacy does not run, for the cap or for want of its trigger, that
record also names each pinned-test flag of the goal (its charter, Step 3), which
no reviewer sees then. Record which dimensions ran and why in the final iteration
record — a skipped dimension must be visible, never silent.

## Step 3 — Fan out (parallel, fresh context, read-only)

Spawn one `Agent(subagent_type: "general-purpose", ...)` per selected dimension
**in a single message so they run concurrently**. Each prompt is Template N from
the `loop-engineering:prompt-craft` skill, carrying: absolute project root, the
goal statement, the file list as paths (never pasted bodies), the dimension
charter below, the output contract, and an explicit read-only clause. Reviewers
report; they never edit. Same for the Step 4 refuters — a refuter with no output
contract returns an essay where the gate needs a yes or no.

**Model routing (cost lever — generic Claude Code tiers, no external plugin):**
dimension reviewers pass `model: "sonnet"`; refuters in Step 4 — a narrow
yes/no question — pass `model: "haiku"`. Only escalate a reviewer to the
session's full model for a `large`-tier goal's correctness dimension. Judgment
stays expensive where it is load-bearing, cheap where the question is narrow.

**No partial credit between reviewers.** If any single reviewer reports a
blocker/major, that finding proceeds to refutation regardless of how clean the
other reviewers came back — one reviewer catching an issue means the issue is
real until refuted; the others' blind spot is exactly the failure mode parallel
review exists to eliminate. Reviewers are never averaged or outvoted.

**Correctness & maintainability charter** — hunt defects a criterion-focused
verifier misses: logic errors on edge inputs (empty, zero, unicode, concurrent),
error paths that swallow or mis-handle failures, resource leaks, off-by-one and
boundary conditions, dead code, misleading names, duplication that will drift.
NOT style preferences.

**Spec fidelity charter** — does the diff deliver the ask, and only the ask?
Read `.loop/prompt.md` (the compiled, signed-off ask) and `.loop/goal.md`, then
report: acceptance criteria missing or only partly delivered; **behavior in the
diff nobody asked for** — scope creep, which a criterion-by-criterion verifier
structurally cannot see, because it only ever looks at what a criterion claims;
and criteria that look delivered but whose implementation contradicts the brief.
Quote the `prompt.md` or `goal.md` line behind every finding. Signed-off
assumptions and `Out of scope` bind here too: work that contradicts one is a
finding, not a bonus.

**Security charter** — trust boundaries first: where does external input enter,
and is it validated *at the boundary*? Injection (SQL/command/path), authn/authz
gaps on new surfaces, secrets in code or logs, unsafe deserialization, missing
escaping at output sinks, overly broad file/network permissions. Report what an
attacker gains, not theoretical smells.

**Test adequacy charter** — do the tests that exist prove what the goal claims?
Changed behavior with no test that would fail if it regressed; tests asserting
implementation detail instead of behavior; the criterion's `Done when:` command
still passing if the feature were subtly broken (proxy gaming, test-side).
The prompt of this dimension also carries, word for word, each pinned-test flag
of the goal, or says there is none: the lines `- flag: … is pinned to the
implementation …` on a test that a criterion of the goal cites or its command runs. The loop filed them under
the active epic's `epic.md` flags, among other goals' lines, or in
`.loop/memory/scratch/run.md`. The reviewer reports each as a minor finding when
the test can ask the same of what a caller gets, and never as more: the test
still proves its criterion, so no iteration and no unlock is spent on it.

**Simplification charter** — what can be deleted or collapsed with zero behavior
change: needless abstraction layers, speculative generality, reimplementations of
stdlib or existing project utilities.

**Output contract (every reviewer):**

```markdown
## Findings (max 5, severity-ordered; empty section if clean)
- **[blocker|major|minor]** <one-line defect> — <file:line> — <concrete failure:
  input/state → wrong outcome> — <smallest fix>
  Repro: <command> → exit <n>; <what it printed or wrote>   (optional)
## Clean
<what was checked and found sound — one line per area>
## Files examined
- <every project file you opened, one path per line, the ones with no finding included>
```

Max 5 findings per reviewer, ranked. A reviewer with nothing real to report says
so — a padded findings list poisons the refutation stage.

**Report per dimension, and never merge the dimensions into one ranked list.** A
goal can pass correctness and fail spec fidelity (clean code, wrong feature), or
the reverse (right feature, unsafe code). Ranking findings across dimensions
lets a clean one mask a dirty one, which is exactly the masking that fanning out
separately exists to prevent. Name the worst finding *within* each dimension and
leave it there; the severity ordering is per-reviewer, and it stays that way
through Step 4, Step 5, and the summary.

## Step 4 — Refute before you fix

Findings are claims, not facts; parallel reviewers produce plausible-but-wrong
findings, and every false finding fixed is a wasted iteration. First judge each
blocker/major by the verifier's convergence rule (`agents/loop-verifier.md`,
Convergence): what it makes a flag is a flag here, a missing test over right code
included; the rest keep their severity. A finding that carries a `Repro:` line is
confirmed or dropped by running that command yourself — confirmed when the exit
code and output show the failure it names. For each remaining **blocker/major** finding (one with no `Repro:`),
spawn a fresh-context refuter:
*"Try to refute this finding with evidence from the code: <finding>. Default to
refuted if the failure scenario cannot actually occur."* Findings the refuter
kills are dropped (logged in the iteration record with the refutation). **minor**
findings skip refutation and go straight to memory scratch — never to iterations.

## Step 5 — Confirmed findings re-enter the loop; no side door

**Record the gate before the first fix**, while the files are still the ones the
reviewers read — the recorder fingerprints them, and that is what later shows
which results a fix reached. Write one JSON array to a scratch file, one object
per dimension that ran, `files` copied whole from its report's
`## Files examined` and `confirmed` counting its blockers and majors that
survived Step 4:

```json
[{"dimension": "security", "result": "1 major confirmed, 2 minor", "confirmed": 1,
  "files": ["src/auth.mjs", "src/session.mjs"]}]
```

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-record.mjs" \
  --review-gate "<dimensions run; findings raised; refuted; confirmed>" --dimensions <that file>
```

With nothing confirmed and no dimension reported due, this record is the gate's
only one: go to Step 6. A record made after a `review-fix` — a re-verification
before the gate — reports every dimension due, clean ones included: run them
again as below before Step 6.

Each surviving blocker/major becomes a **normal loop iteration**: implement the
fix → `loop-verifier` verdict → record → `loop-breaker` check. On a run marked
`"scope_record": "required"`, a fix's pass that names criteria carries its
verifier: `--kind review-fix --verdict pass --criterion <ids> --verifier-agent <id>`. Review findings
get no shortcut past the gates; the breaker still bounds the whole run — if
review fixes exhaust the iteration budget, the budget policy in the loop-engine
skill decides what happens next — never a silent expansion.

After the fix iterations, **do not re-run the full gate** — ask the recorder what
the fixes reached:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-record.mjs" --review-rerun
```

Under `re-run:` it names the dimensions due — correctness, the ones that raised a
confirmed finding, and any with an examined file that changed — and under
`carried:` the results that stand. Run each due dimension once, with a **fresh
reviewer instance**: the re-reviewer must not be the conversation that produced
round one's findings, or it anchors on its own prior judgment and rubber-stamps
the fix. Its brief lists the dimension's stored paths
(`review_gate.dimensions.<name>.files` in `state.json`) and the files the fixes
changed. A second full sweep on an already swept diff is where review cost runs
away.

Then refute (Step 4) and record the re-run dimensions with `--dimensions`, before
any fix for what they found. The recorder refuses a record that leaves out a due
dimension. A finding the re-run confirms is a fix iteration like any other, and
`--review-rerun` follows it again; so it does for any later `review-fix` that
changes a file, one answering a refused close included. The gate is through when
`re-run:` prints `none` and nothing waits for a fix; at the budget cap, what
still waits is a flag (Step 6).

**Evidence cost, across the whole goal.** An iteration in the middle of a goal
runs the mutation checks of the functions it changed, its new test cases and the
suite of the file it changed. Every mutation check, every suite, and the
before/after red-green check of every test (flip the expected result and watch
the test fail) run once per goal, on the final files, before the verifier that
claims the last criterion — and again only if a later iteration changes those
files. Re-running all of it on every iteration re-proves what did not move.

## Step 6 — Then, and only then, `done`

When fixes ran, record the gate's outcome before anything else in this step — the
dimensions stay as Step 5 left them. It is made again after any later
`review-fix` pass, a re-verification included (history cannot tell one from a
fix), once what `--review-rerun` lists has run: on a marked run (loop-engine
skill) `--status done` and `loop-close.mjs close` are refused while such a pass
is newer than the last record of the gate:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-record.mjs" \
  --review-gate "<dimensions run; findings raised; refuted; confirmed; fixed>"
```

The gate ran on 51 of 58 runs in a real archive and left a machine-readable
trace on four — the most expensive step in the loop was the least visible
afterwards, so no later reader could tell a thorough gate from a skipped one. A
clean gate records that it was clean; silence is not a result.


Gate clears (no unrefuted blocker/major) → write `done` with `node
"${CLAUDE_PLUGIN_ROOT}/scripts/loop-record.mjs" --status done` and proceed to
memory compounding. A refusal for the gate alone asks for the gate again, at the
budget cap too. One that says `limits-changed` is the user's to answer
(loop-engine skill, Held limits). Any other names the stale or unsatisfied
criteria: answer it by re-verification ("When `done` may be written" in the
loop-engine skill) — at the budget cap, by `stuck`. At the budget cap, open
findings are flags rather than fix iterations (the budget policy in the
loop-engine skill). Findings worth keeping (a real gotcha, a pattern, a dead
hypothesis from a refuted fix) go into scratch for distillation; the review
summary (dimensions run, findings confirmed/refuted/fixed) goes into the final
iteration record.

## Epic gate — the items together, at the integration point and the last close

The per-goal gate reviews one goal's diff; an epic can pass it item by item and
still ship a rule fixed at one item's site and left at a sibling another item
touched. The epic gate reviews the items together: after the last row in
the run's order that is not an integration row has closed (`loop-close.mjs
close` exit 0), before the epic retro — the retro waits for any integration row
it appends. An integration row (Sub-goal opening `integration — `, the prefix
`append` writes) skips it, and `append` refuses a second row while one is open:
a later gate's findings go to the user, not onto another row. `loop-close.mjs
close` names the gate on the row whose close leaves every other
non-integration row done, `loop-archive.mjs run` holds that row's run, and
`loop-archive.mjs epic` holds the epic, until `--epic-gate` is recorded.

It also runs once mid-epic, when the row whose `Cond.` reads `integration point`
has closed (`loop-close.mjs close` says so): the same charter over the items
closed so far, before the next item's design gate — which cannot archive that
item's run (`loop-archive.mjs run`) until the gate is recorded with
`--epic-gate`. An integration row it appends runs next, before the items after
the point; under a spent item cap it waits, as any new item does, for the user's
`set --cap` (loop-engine skill, Held limits). When the point is also the last
non-integration row, the two are one gate.

**Charter — cross-item only**, one fresh reviewer per line, in parallel:
- a sibling site one item fixed and another item left standing;
- logic duplicated across items drifting apart;
- an epic invariant a later item broke — including a refusal path, added after
  the item that proved "a refusal writes nothing", that writes a file;
- spec fidelity of the whole against `epic.md` (its goal and ACs);
- the tenth man's deferred findings: the upheld `major` and `minor` findings
  of every hands-off item the tenth-man-arbiter let PROCEED, printed by
  `node "${CLAUDE_PLUGIN_ROOT}"/scripts/loop-critique.mjs deferred --epic <slug>`
  as a ```loop-findings block. This reviewer drops each finding a later item
  already fixed (with the `file:line` that shows it) and keeps the rest; it
  owes no new findings of its own. A clean ledger prints `no deferred findings`.

Never the per-goal dimensions on the accumulated diff: each item already had
its gate. Refute each blocker/major as in Step 4 — the deferred lines too: an
arbiter upheld them against one design, and the code may have moved since.
Confirmed ones, the deferred lines among them, go into one fenced block, fences
at column 0, so every fix lands on the one integration row:

````markdown
```loop-findings
- major: <finding — file:line where it holds>
```
````

and `node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-close.mjs" append --findings-file
<that file>` turns them into one numbered integration row, adds its id to
`run.json`'s order, and run-gate holds the session for it; minors go to memory
scratch. With no confirmed blocker/major, `append` is not run and the runner goes
on to the retro. Either way record the gate: `loop-record.mjs --epic-gate
"<lines run; raised; refuted; confirmed; row N or none>"`.

