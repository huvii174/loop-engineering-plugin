# loop-engineering

A plugin for Claude Code and Codex implementing **goal-based engineering loops**: a
confidence-gated design step that compiles your ask into an engineered brief,
persistent plan→act→verify iteration toward a verifiable goal, evidence matched
to the surface it lives on, **compounding memory** after every run, and mermaid
visualization of the loop's execution.

Inspired by Claude's [Getting started with loops](https://claude.com/blog/getting-started-with-loops)
(goal-based loop), [cobusgreyling/loop-engineering](https://github.com/cobusgreyling/loop-engineering),
and the memory-compounding pattern of
[EveryInc/compound-engineering-plugin](https://github.com/EveryInc/compound-engineering-plugin).
Prompt-engineering knowledge is adapted from
[nidhinjs/prompt-master](https://github.com/nidhinjs/prompt-master); the honest-counter,
evidence-routing and memory-lifecycle rules are adapted from
[deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness).

## What ships

| Kind | Name | Job |
|---|---|---|
| command | `breakdown` · `run` · `design` · `loop` · `status` · `memory` | the six entry points (table below) |
| skill | `interview` | the questioning method: design tree, frontier rounds, the two-part gate, the escape hatch |
| skill | `loop-engine` | `.loop/` state contract, iteration record format, breaker semantics, tier routing |
| skill | `loop-memory` | index/body split, four memory shapes, promotion gate, entry lifecycle, recall budget, calibration examples |
| skill | `loop-review` | the review gate: parallel fresh-context reviewers, adversarial refutation |
| skill | `prompt-craft` | compiles the ask into `.loop/prompt.md`; composes every `Agent()` brief |
| agent | `loop-verifier` | per-iteration verdict, reject-by-default, owns the evidence routing table; check 8 mutates each cited test to prove it can go red, and flags one that goes red when only the code's inside changes |
| agent | `plan-critic` | tenth man against the signed-off design, before any iteration runs; every finding carries a severity (`blocker`/`critical` make it REJECT); attack 8 re-runs every `Sites:` grep (exercised on `fixtures/sites-critic/`), attack 9 holds a redesign to its excluded directions, attack 10 reads the evaluator lock |
| agent | `tenth-man-arbiter` | under `--hands-off`, rules a disagreement with the tenth man past two open rounds — each finding of the judged round UPHELD or OVERRULED with its severity; PROCEED defers, REDESIGN stops (outcome computed by code) |
| agent | `epic-planner` | proposes the backlog; never designs, never edits |
| hook | `boundary-gate` · `memory-gate` · `run-gate` · `agent-track` · `loop-reminder` · `memory-recall` | the deterministic layer (see below) |
| script | `loop-breaker.mjs` | the circuit breaker, as code rather than as a prompt |
| script | `loop-critique.mjs` | the tenth man's verdicts as records — `.loop/critique/r<N>.md` (severity counts, a mislabelled verdict rounded up to REJECT) and the arbiter's rulings `a<N>.md` (a PROCEED also copied to the epic ledger), bound to `run_id` and the design they judged, written by `agent-track` from the agent's own report — the hand-back message or its last message (`record`/`rule` relay them on Codex; `status` reads them; `excluded` prints a REDESIGN's excluded directions; `deferred --epic` prints the ledger as `loop-findings`). The breaker reads them before iteration 1 |
| script | `loop-record.mjs` | the only script that adds to `state.json.history` — holds the verdict enum, reconciles the recall inbox, refuses rather than half-writes, and, on a marked run, refuses `done` while a review fix is newer than the last recorded review gate; keeps the review gate per dimension with the files each one examined, and names what a fix sends back to review (`--review-rerun`) |
| script | `loop-scope.mjs` | the files a verdict rests on — what each criterion cites and what the verifier read, fingerprinted by `agent-track` at the verifier's stop into `.loop/scope/<agent>.json`, copied into a pass's history entry by `loop-record.mjs --verifier-agent` on runs marked `"scope_record": "required"` |
| script | `loop-lock.mjs` | the evaluator lock — which files a goal is judged on, their snapshot in `.loop/lock.json` (of a hidden criterion its sha256 alone), and what a Bash, Monitor or PowerShell command writes, read from its text; `list` shows what a goal locks, excepts and leaves open, and which files an accepted reason has opened or changed. A locked file is meant to change only through an iteration whose reason a `loop-verifier` accepted; the recorder opens it for that iteration, and the criteria that rest on it are judged again. Its write forms are data in `fixtures/loop-lock/`, run by `test-loop-lock.mjs` |
| script | `loop-limits.mjs` | the held limits, and your command to change one (`set` · `open-goal` · `accept` · `restore`; `show` is open to the agent too). The values that decide when a run has to stop are kept in `.loop/limits.json`, the item cap of an epic run in `.loop/cap.json`; the breaker, the recorder and the close stop at any that reads otherwise (`goal.md`: at a stop). A run that follows an unfinished one says so on its first check |
| module | `hooks/held.mjs` | what `boundary-gate` asks for the held limits: whether a shell command runs your part of `loop-limits.mjs`, and whether an edit or a command switches the hooks or the plugin off |
| module | `hooks/hidden.mjs` | the hidden criteria, further conditions a user may ask for at the design gate: a fresh agent or the user writes them, a `loop-verifier` judges them, the implementer does not see them (loop-engine skill, Hidden criteria). It says which calls of Read, Grep, Glob, Bash, Monitor and PowerShell would show a file under `.loop/hidden-criteria/` while the loop runs; `boundary-gate` refuses those to everyone but a `loop-verifier`. What is refused, and what passes though it shows one, is data in `fixtures/hidden-criteria/`, run by `test-hidden-criteria.mjs` |
| script | `loop-archive.mjs` | run/epic archiving, hygiene sweep, retention — deterministic, so the layout cannot drift; the hidden criteria a run was judged by go with it; `run` refuses the integration point's and the last row's run, and `epic` the epic, until its epic gate is recorded (`run` · `epic` · `hygiene` · `prune`; all support `--dry-run`, `prune` is dry until `--yes`) |
| script | `loop-close.mjs` | an epic item's close as code — `plan` lists what the close verifier re-runs (upstream `proven.md` criteria, the item's own, its claimed ACs; `Kind: dated` ones as context), `close` writes `done` only when the verifier's ```loop-close block marks every id met; `append` turns the epic gate's findings into one numbered integration row on the backlog and `run.json`'s order; tested on `fixtures/dogfood-epic/` (hash-pinned) by `test-loop-close.mjs` |
| script | `memory-lint.mjs` | store health as code — `reach` (a body no trigger can reach), `budget`, `schema`; blocks the memory gate, runnable by hand during a pass |
| script | `migrate-memory.mjs` | one-way migration of a flat memory store into the index/body tree; `--solutions` assigns the stable `S-NNN` handles that let a slug be renamed |
| Codex skill | `loop-breakdown` · `loop-design` · `loop` · `loop-run` · `loop-status` · `loop-memory` | the six command equivalents, loading the shared workflows through `codex/runtime.md` |
| Codex skill | `loop-interview` · `loop-engine` · `loop-memory-contract` · `loop-review` · `loop-prompt-craft` | adapters for the five shared contracts |
| Codex skill | `loop-verifier` · `loop-plan-critic` · `loop-arbiter` · `loop-epic-planner` | role procedures for fresh-context Codex delegation |
| script | `package-codex.mjs` | builds a standalone Codex ZIP from an explicit runtime allowlist |

## Install (import into any project)

### Codex

```bash
codex plugin marketplace add huvii174/loop-engineering-plugin
codex plugin add loop-engineering@loop-engineering-marketplace
```

For a local clone, replace the first command's repository with its absolute
directory path. Restart Codex after installation, then invoke `$loop-engineering:loop-design`
with your goal, `$loop-engineering:loop-breakdown` with your epic, or `$loop-engineering:loop-status` for progress.
The six entry points and distribution steps are in [docs/codex.md](docs/codex.md).

Codex requires Node.js 18+ and fresh-context subagents for verification and
review. The Codex package uses workflow checks and deterministic scripts;
Claude's lifecycle hooks are disabled, so ambient recall and mechanical
edit/stop blocking are available only in the Claude installation.

### Claude Code

```
/plugin marketplace add huvii174/loop-engineering-plugin
/plugin install loop-engineering@loop-engineering-marketplace
```

(Equivalent CLI: `claude plugin marketplace add huvii174/loop-engineering-plugin`
then `claude plugin install loop-engineering@loop-engineering-marketplace`.
From a local clone, pass the directory path to `marketplace add` instead.)

**Three similar names — don't mix them up:**

| Name | What it is | Where you use it |
|---|---|---|
| `loop-engineering-plugin` | the GitHub **repo** | `marketplace add huvii174/loop-engineering-plugin` |
| `loop-engineering-marketplace` | the **marketplace** declared inside it | the part after `@` in `plugin install` |
| `loop-engineering` | the **plugin** itself | `plugin install loop-engineering@…`, command prefix `/loop-engineering:…` |

**Update gotcha:** `claude plugin install` does **not** upgrade an existing
install. To get a new version: `claude plugin marketplace update
loop-engineering-marketplace` then `claude plugin update
loop-engineering@loop-engineering-marketplace`, and restart the session to apply.

**⚠ Restart is not optional.** A session started before an install/update keeps
serving the OLD command text and — worse — leaves the hooks **inert**, while
`claude plugin list` happily reports the new version. Nothing warns you. Two
skew tells: the breaker prints `[plugin vX.Y.Z]` read from disk on every check
(compare it against the behavior you're seeing), and a skill/agent named in
this README that fails to resolve in-session means the session predates the
install. When in doubt: restart.

## The loop

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/loop-lifecycle-dark.svg">
  <img alt="How one loop iteration runs" src="docs/diagrams/loop-lifecycle.svg">
</picture>

Design choices grounded in the sources: the exit is gated by a **separate
fresh-context verifier**, not the implementer's own judgment (the blog's core
goal-based-loop mechanism; loop-engineering's maker/checker split — "the
implementer never grades itself"). Stop conditions form a **circuit breaker**
(stagnation / frustration / no-progress / budget) rather than a single retry
cap, and failed iterations feed an "already tried — do not repeat" list into the
next one.

### The breaker is code, not a prompt

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/circuit-breaker-dark.svg">
  <img alt="The circuit breaker decides, in code" src="docs/diagrams/circuit-breaker.svg">
</picture>

`scripts/loop-breaker.mjs` (zero dependencies, runs on the Node that ships with
Claude Code) reads `.loop/state.json` and decides deterministically:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-breaker.mjs"            # 0 continue · 2 stop · 1 state error
node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-breaker.mjs" --context   # "already tried" block
node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-breaker.mjs" --json      # machine-readable verdict
```

The loop runs it before every iteration and cannot overrule exit `2`. Failure
signatures are normalized (timestamps, hex addresses, paths → basenames, numbers
→ `#`) so "the same error" survives volatile detail; approach similarity is
trigram Jaccard raised by containment at 0.85, so a reworded retry still counts
as a repeat. Thresholds are per-loop via a `breaker_thresholds` object in
`state.json`. The field holds **thresholds, never counters** — counters are recomputed
from `history` on every run — so a non-positive value is refused in favour of the
default with a warning naming the field. (The former spelling `breaker` is still
read; setting both warns and prefers the new one.) Verify with
`node scripts/test-loop-breaker.mjs` (119 checks).

What the breaker counts and where it stops is yours, not the loop's: from a
run's first iteration on, its budget, its thresholds, its reset and its history
are held, and so are `goal.md` through a stop and the item cap of an epic run.
The agent's own edits of them are refused; changed in another way, they stop the
run, `goal.md` as it goes on after a stop. When one of them has stopped a loop,
it shows you the line that lets it go on, with the real path in place of the
variable. You type it, with a leading `!` or in a terminal (on Codex these are
rules without a lock: `codex/runtime.md`):

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-limits.mjs" set --max-iterations <new> --reason "<why>"
```

The other words of the command, and what this lock doesn't cover, are in the
loop-engine skill, Held limits. Verify with `node scripts/test-loop-limits.mjs`
(109 checks).

Two rules keep those counters honest, both derived from recorded state rather
than from anything the loop says about itself. **Bookkeeping passes are
transparent to the failure chain**: a passing iteration that closed no criterion
(`criteria_passed` did not rise) neither counts as an attempt nor resets one, so
`fail → tidy the records → fail` still reads as two consecutive failures.
Recording work is not progress and must not be able to launder a stuck loop;
fails are never transparent, so labelling a failure as bookkeeping buys nothing.
And **one counter short of a threshold prints an `ADVISORY` and still exits
`0`** — the loop gets one warning it can act on (change the approach, target a
criterion, split the increment) before the breaker takes the decision away. An
advisory never stops a run: a nudge that can halt the loop is a stop condition
wearing a disguise.

### Hooks — enforcement, not capture

Six deterministic hooks close the gaps prompts can't: everything else in
this plugin runs *inside* the loop, so nothing could catch a session that ends
mid-habit — or one that never typed a slash command at all. All are
stat/glob/string checks only (no model calls), exit in microseconds when a
project has no `.loop/`, **fail open** on any error, and can be disabled with
`LOOP_HOOKS_OFF=1`. While a project has a run (`.loop/state.json`) they hold from
any directory in it, so a session that has done `cd src` meets the same ones;
between two runs, count on them at its root alone. A directory with a `.loop/` of
its own is a project of its own; while it has no run, edits and commands made from it
are held to the run above it as well. Each runs in exec form (`node` + the script path, no
shell), so on Windows none of them goes through Git Bash. To keep the agent off Git Bash
too, set `{"shell":{"gitBash":false}}` in `.loop/config.json` (or
`LOOP_GIT_BASH=off`): `boundary-gate` then refuses the Bash tool and Monitor
commands, and `loop-reminder` names the PowerShell route for the plugin's
scripts.

| Hook | Event | What it does |
|---|---|---|
| `boundary-gate` | PreToolUse (Edit/Write/MultiEdit/NotebookEdit · Agent/Task · Bash/Monitor/PowerShell · Read/Grep/Glob) | While a loop is `running`, blocks edits to paths under `Do not touch:` lines in goal.md's `## Global boundaries` — a Must-not upgraded from caught by the verifier to refused by code. In the same status, blocks writes to `goal.md` and to the files its `Evidence:` fields name, from the edit tools and from the shell forms it can read (limits: the loop-engine skill, The evaluator lock), and refuses a call that would show a file under `.loop/hidden-criteria/` to anyone but a `loop-verifier` (limits: Hidden criteria, in the same skill). In every status, refuses a verifier's payload that repeats a hidden criterion, and blocks edits under `.loop/critique/` and the epic ledger `.loop/epics/<slug>/rulings/`: the tenth man's records are written by code. Refuses a `plan-critic` or `tenth-man-arbiter` spawn carrying `name`: with agent teams on it runs as a teammate, whose report never reaches `agent-track`. Refuses a shell command, in Bash, Monitor or PowerShell, that reaches `.loop/scope/`: what a verifier read is recorded by code too. From a run's first iteration until it is `done` or archived, refuses what would change a held limit: an edit of such a field in `state.json`, a shell write of that file or of the snapshots, an edit of `goal.md` at a stop, another cap in `run.json`, the user's words of `loop-limits.mjs`, and an edit or a command that switches the hooks or this plugin off (limits: Held limits, in the same skill). Refuses the Bash tool and Monitor commands when Git Bash is switched off for the project |
| `memory-gate` | Stop | Blocks ending the session (once) when the loop reached a terminal state but `.loop/memory/` wasn't touched afterwards, scratch was never distilled, recalled entries were never accounted for in a `Recall:` line, or an `_index.md` is over its reading budget. **Ad-hoc branch:** with no loop involved, if the session edited files while working through errors and captured nothing, nudges once for a one-liner in `scratch/adhoc.md` |
| `run-gate` | Stop | While `.loop/run.json` names an epic run and its backlog still has an item not `done`, blocks ending the session and names the next item — the runner's continuity as code rather than prose. Silent on every legitimate stop and bounded by a nudge cap — both defined once, in the loop-engine skill's `run.json` section |
| `agent-track` | SubagentStart / SubagentStop · PostToolUse on `SubagentHandback` | Keeps one empty file per running subagent under `.loop/.agents-running/<session>/`, so `run-gate` stays silent while the session waits on an agent it spawned (a file older than 30 minutes no longer counts). It also records a `plan-critic`'s report — and a `tenth-man-arbiter`'s ruling, whose PROCEED it copies to the epic ledger in this session's project — verbatim through `loop-critique.mjs` — the message it hands back through `SubagentHandback` (auto mode), else its last message at stop — so the verdict reaches disk without passing through the designer. Always exits 0; writes nothing without a plain `session_id` and `agent_id`; the silence is capped at 20 stops per position |
| `loop-reminder` | SessionStart | One context line when the project has an open (`running`/`stuck`) loop, one more when `.loop/run.json` holds an open epic run (progress, next item, the resume command), plus a **memory digest** (what `.loop/memory/` holds) so ad-hoc sessions know the store exists, and a warning when nothing in the store is tracked by git — silenced by `{"memory":{"git":false}}` in `.loop/config.json` or `LOOP_MEMORY_GIT=off`; with Git Bash switched off, the PowerShell route with the resolved scripts path |
| `memory-recall` | UserPromptSubmit | **Ambient recall** — keyword-matches the indexes against each (non-slash) user prompt. A strong match arrives with its **body already inlined**; weaker ones arrive as a trigger plus the exact `grep` that opens the body — a pointer nobody follows is a recall that did not happen. 5-entry budget, labeled supplementary, injected IDs logged to `.loop/.recall-log` |

Deliberately NOT hooks: memory *distillation* (needs judgment — the ad-hoc nudge
collects raw one-liners, but only `/loop-engineering:memory` turns scratch into
durable entries) and self-evaluation (the breaker already runs as code inside the
loop). Verify with `node scripts/test-hooks.mjs` (1289 checks); the scripts have
their own suites — `test-loop-lock.mjs` (107), `test-loop-scope.mjs` (253),
`test-loop-record.mjs` (197), `test-loop-breaker.mjs` (119), `test-loop-close.mjs`
(347), `test-loop-limits.mjs` (109), `test-loop-archive.mjs` (118), `test-loop-critique.mjs` (770),
`test-hidden-criteria.mjs` (61), `test-hidden-held.mjs` (66),
`test-project-root.mjs` (1002), `test-memory-lint.mjs` (27),
`test-migrate-memory.mjs` (92), `test-codex.mjs` (13). The agents' prompts have an
eval suite, 14 cases under `evals/`, run by hand before a release with
`evals/_tools/suite.sh <new dir>`; it calls the model, about 13 USD.

## Commands

| Command | What it does |
|---|---|
| `/loop-engineering:breakdown "<epic>"` | BA/PM gate for big goals: epic-level interview (WHAT/why/order — never implementation) run to the same two-part gate as `design`, then the `epic-planner` agent proposes vertical-slice sub-goals with seed `Done when:` lines, dependencies, and risk-first ordering; you sign off; writes `.loop/epics/<slug>/epic.md` + `backlog.md` (one instance dir per epic — epics never overwrite each other; `.loop/active-epic` points at the one in play, and closed epics are archived while their knowledge rollup in `.loop/memory/epics/` lives on). Each sub-goal then goes through the design gate one at a time. |
| `/loop-engineering:run [slug] [--hands-off]` | Epic runner: executes the signed-off backlog end-to-end in dependency order — no more typing `design` per item. Front-loads every interview in a batched pre-flight (an autonomous run must never count on asking mid-flight), then drives each item through the full design→loop→memory pipeline with every gate intact. One `stuck` item stops the runner; `--hands-off` trades questions for explicit assumptions + mandatory tenth-man on every item (held by the breaker; the strongest model available, differing from the designer's when one exists); a dispute past two open critic rounds is ruled by the `tenth-man-arbiter`, not by you — a PROCEED runs the item and defers its upheld major/minor findings to one fix pass at the epic gate, and only an upheld blocker or critical stops the runner (`stuck — redesign`, re-interview with those directions excluded). A critic or arbiter that cannot be spawned stops it too. The run is recorded in `.loop/run.json`, and the `run-gate` hook holds the session open until the backlog is done — the runner no longer depends on the model choosing not to summarise. Parallelism is opt-in and worktree-only. |
| `/loop-engineering:design "<goal>"` | Interview-gated design: maps the ask as a design tree and asks the whole **frontier** each round — every question numbered, each carrying its recommended answer — while facts it can look up itself go to a subagent instead of to you. Once the frontier is empty **and** min-dimension confidence ≥ 95% (or you sign off its explicit assumptions) it first **compiles your ask** into `.loop/prompt.md` for a one-line sign-off, then writes `.loop/goal.md` + `.loop/design.md`. Reads memory first so it never re-asks answered questions. The finished design then faces the **tenth-man `plan-critic`** — a fresh-context agent obliged to assume the signed-off plan is wrong and attack it with evidence (max 2 revise rounds; approvals carry the surviving dissent on record; trivial designs skip it visibly). |
| `/loop-engineering:loop [max]` | Runs the goal-based loop: one small verifiable increment per iteration, evidence-based verification against the success criteria, append-only iteration records, resumable from `.loop/state.json`. Fails don't stop it — bounded stop conditions do. An increment that **fixes** something runs the defect protocol first: one command that goes red on this defect, already run once, before any theory. When the last criterion passes, a **review gate** fans out parallel fresh-context reviewers (correctness always; spec fidelity, security, test-adequacy and simplification when their triggers fire), refutes findings before believing them, reports per dimension without reranking across them, and feeds confirmed ones back in as normal iterations — only a cleared gate writes `done`. |
| `/loop-engineering:status` | Read-only dashboard: mermaid pipeline with current position, iteration timeline, success-criteria checklist with evidence, delegated agents, breaker counters with any standing advisory, or what the breaker stops at before it counts, next action. |
| `/loop-engineering:memory` | Compounding step — the loop performs the same procedure inline at every stop: harvest → distill → merge learnings into `.loop/memory/`, promote repo-wide facts into the host `CLAUDE.md`, then a **hit-rate pass** that reads `.loop/.recall-log` against the run's `Recall:` lines to find triggers that over-match, and the correct entries nobody could reach. Pruning consolidates and demotes; bodies are never trimmed for size. |

## State layout (created in your project)

```
.loop/
  active-epic      # (epics only) one line: the epic slug currently in play
  epics/<slug>/    # (epics only) one instance dir PER epic — never overwritten:
                   #   epic.md (statement + acceptance) + backlog.md (items + status)
                   #   closed epics move to archive/epics/<slug>/
  prompt.md        # the ask, compiled after the 95% gate and signed off by you
  goal.md          # ACTIVE goal + verifiable success-criteria checklist
  design.md        # architecture + ordered work breakdown
  state.json       # loop position — makes the loop resumable
  limits.json      # what the run is held to: written by the scripts and your command, never by the agent
  iterations/      # one append-only record per iteration
  archive/<run>/   # finished sub-goal runs, moved here by the design gate
  .recall-log      # IDs auto-recall injected — what each run's `Recall:` line answers to
  parallel.json    # worktree slices, when a run fans out (absent otherwise)
  memory/
    learnings/
      _index.md    # TRIGGERS: one <=200-char line per entry + "## Never store".
                   # The only half read by default — this is what stays flat.
      env.md · gotchas.md · patterns.md · dead-ends.md
                   # BODIES: uncapped, reached by `### L-NNN` anchor when a trigger fires
    decisions/
      _index.md · durable.md · <epic-slug>/item-<N>.md
                   # sharded by epic so an epic's decisions retire with it;
                   # supersede links (not the directory) carry the history
    solutions/     # full entries for non-trivial solved problems (typed frontmatter)
    epics/         # per-epic rollup: what each sub-goal taught + epic retro
    scratch/
      run.md       # this run's raw notes    adhoc.md  # captured OUTSIDE loop runs
                   # both emptied by every /loop-engineering:memory run
```

**Why the store splits in two.** A long-lived project's knowledge grows without
bound; what must stay flat is the cost of reading it by default. So growth lands
in bodies, which are unbounded and cold, while the index grows only with the
number of distinct *kinds* of problem — and the consolidation trigger keeps
pushing it back toward kinds. Migrate an existing flat store with
`node "$CLAUDE_PLUGIN_ROOT"/scripts/migrate-memory.mjs --dry-run` first (in a
host project the script lives in the plugin install dir, not your repo — easiest
is to ask Claude, whose commands resolve that variable); it renames the sources
to `*.pre-migration` rather than deleting them.

## Epic flow (big goals)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/epic-flow-dark.svg">
  <img alt="An epic, from statement to retro" src="docs/diagrams/epic-flow.svg">
</picture>

Sub-goals run sequentially against one `.loop/` by default; truly independent
items can run in parallel git worktrees (one `.loop/` each).

## Memory compounding

Memory combines two lineages: **tiering and promotion governance** from
[memory-engineering](https://github.com/cobusgreyling/memory-engineering) with
**per-entry craft, greppable retrieval and garbage collection** from
compound-engineering.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/memory-compounding-dark.svg">
  <img alt="Every run leaves the store smarter" src="docs/diagrams/memory-compounding.svg">
</picture>

**One size does not fit all knowledge.** A one-liner is right when the action
*is* the knowledge ("run `pnpm test --filter api`, not the full suite — needs
docker"). It is wrong for a debugging journey: compressing that to one line keeps
the conclusion but loses the discrimination that tells a future session whether
the entry even applies. So the escalation rule is explicit rather than a judgment
call — **>2 iterations, or a root cause that differed from the first hypothesis,
or "when does this apply?" needing more than one line** → a full `solutions/`
entry with `What didn't work` and `When this applies` sections.

**Epic knowledge compounds too.** Every sub-goal stop appends what it taught *and
a slice verdict* (`well-sliced` / `too coarse` / `too fine` / `wrong boundary`) to
the epic rollup; the last item writes a retro naming exactly one change for the
next breakdown. `/loop-engineering:breakdown` reads those retros **first** and
treats them as binding — without that link `epic-planner` would re-propose the
same bad slices forever.

**Nothing reaches the host `CLAUDE.md` unreviewed.** That file loads into every
future session, so promotion requires the user or the verifier agent, and scratch
is never promoted directly. Recall runs under a budget — retrieval without one is
just context spam — and what it hands over is accounted for: every injected ID is
marked `applied` or `dismissed with a reason` in the run's record, because memory
read and silently ignored is indistinguishable from memory never read.

**Entries have a lifecycle, and the destructive end of it has rules.** A
decision without the alternatives it beat is not recorded but asserted, so
`alternatives rejected:` is mandatory. A dead end is kept only while the path it
names is still tempting and deleted once its premise is gone. An entry is never
edited into a different conclusion: it is replaced, or superseded by an entry
that links back. A consolidation transfers every unique rationale, alternative
and failed attempt before the absorbed entry disappears. `.loop/archive/` is
frozen: history to read, never authority to cite. And because rules alone do not
decide the hard cases, the skill carries **worked keep/delete/demote examples**
with their lengths, plus the reminder that length and age are discovery aids
rather than criteria — and that the index budget is a trigger to run
maintenance, never a quota to prune toward. What relieves it is **Consolidate**
and **Demote**, not deletion: a body costs nothing until its trigger fires, so a
grounded entry loses its index line long before it loses its knowledge.

**Evidence is matched to the surface it lives on.** Each `Done when:` names the
surface (behavior, CLI output, model-visible text, docs, published artifact,
migration, performance, deletion) and the narrowest check that would fail if the
work were wrong; `loop-verifier` carries the routing table and refuses a broad
green suite offered in place of the missing narrow check. `INCONCLUSIVE` is
narrow: the verifier ran the criterion's own check at least three times and
the outcomes stayed mixed — it ticks nothing and the loop continues. `ESCALATE_HUMAN`
carries a proof burden of its own — command, exact error, the unchanged retry,
and what makes the failure environmental — because escalate entries are excluded
from the breaker's counters, and an escalation nobody has to justify is the
cheapest way to launder a stuck loop.

## The interview gate (frontier + the 95% rule)

`design` and `breakdown` share one questioning method (the `interview` skill).
It maps the ask as a **design tree** — every decision branching into the ones
hanging off it — and asks the **frontier** each round: every question whose
prerequisites are already settled, so nothing is answered on top of a guess
about a question still open. Batch size follows that dependency rather than a
cap, because the scarce resource is your round-trips. Every question carries the
model's recommended answer, so a round you agree with closes in one line. Facts
it could look up itself (what the code does today, what a config holds) go to a
subagent rather than to you; only the questions downstream of that lookup wait.

The gate has two parts and needs both: the **frontier is empty** (structural, and
you can read the rounds back and say "you never asked about X") **and**
**min(dimensions) ≥ 95%** (depth — the minimum, never the average, so 99% on
scope cannot hide 70% on edge cases). If the gate is unreachable after ~5 rounds,
or you say "just go", it lists numbered assumptions with their defaults and gets
your sign-off instead of guessing silently.

## Prompt compilation (what happens after the 95% gate)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/prompt-compilation-dark.svg">
  <img alt="From a raw ask to a briefed agent" src="docs/diagrams/prompt-compilation.svg">
</picture>

A goal can survive the interview and still reach the model in a shape that
loses half of it. The `prompt-craft` skill closes that gap, and it does exactly
two things.

It compiles the ask. Between the confidence gate and the design artifacts, the
design command writes `.loop/prompt.md`: objective, carry-forward context,
target state, scope, constraints, acceptance criteria, stop conditions, and
your original words quoted verbatim as inert evidence. Compilation restates
what the interview settled; it may not add scope. If compiling exposes a
decision nobody made, that is a gate failure, so the interview reopens for one
round or the gap becomes a numbered assumption. You sign the brief off in one
line, and its criteria travel into `goal.md` as `Done when:` plus `Must not:`
pairs.

It composes every agent brief. No `Agent()` in this plugin is spawned from an
ad-hoc sentence. The verifier, the tenth-man critic, the epic planner, the
review-gate reviewers and any executor the Act step delegates to all receive
the same brief shape: absolute project root, one deliverable, inputs as paths
rather than pasted bodies, forbidden actions, an explicit output contract, and
stop conditions. A six-point lint runs before the spawn. The reasoning is
mechanical: a subagent has fresh context, one turn, and no way to ask what you
meant.

The prompt-engineering body of knowledge behind it (37 failure patterns,
templates A to O, and per-tool routing for everything from Claude Code to
Midjourney) lives in `skills/prompt-craft/references/`, adapted from
[nidhinjs/prompt-master](https://github.com/nidhinjs/prompt-master) v1.7.0
(MIT) and rewired around this plugin's gates.
