---
name: loop-engine
description: State contract and mechanics of the goal-based engineering loop — .loop/ directory layout, iteration record format, stop conditions, resumability. Load when running /loop-engineering:loop or reading/writing .loop/ state.
---

# Loop Engine — Goal-based Loop Contract

A goal-based loop iterates toward a **verifiable goal** instead of a fixed step
count: each pass plans one increment, acts, verifies against the goal's success
criteria, records state, and repeats. The loop, not a human, decides "not done
yet" — but only inside explicit, bounded stop conditions.

## .loop/ directory (lives in the host project root)

```
.loop/
  active-epic        # (epics only) one line: the slug design/loop operate on
  epics/<slug>/      # (epics only) one instance dir PER epic — never shared
    epic.md          #   epic statement + acceptance criteria
    backlog.md       #   ordered sub-goals + status
  prompt.md          # compiled, signed-off form of the ask (design gate output)
  goal.md            # ACTIVE goal + verifiable success criteria (design gate output)
  design.md          # architecture + ordered work breakdown (design gate output)
  state.json         # machine state — single source of truth for loop position
  lock.json          # the files this run may not change, with sha256 — written by boundary-gate, never by hand
  limits.json        # what this run is held to (Held limits, below) — written by the scripts, never by hand
  cap.json           # (epics only) the item cap of each open epic, held the same way
  hidden-criteria/   # optional: criteria the implementer does not see (Hidden criteria, below)
  iterations/
    0001.md          # one record per iteration (append-only)
    0002.md
  critique/
    r1.md            # one tenth-man round each — written by agent-track / loop-critique.mjs, never by hand
  archive/
    <run_id>/        # finished goal runs (archived by the design gate)
    epics/<slug>/    # closed epic instances (archived when the retro is written)
  .recall-log        # IDs auto-recall injected — what the `Recall:` line answers to
  .memory-gate-key   # (runs only) the terminal state memory-gate already blocked once
  parallel.json      # worktree slices, when a run fans out (absent otherwise)
  run.json           # (epics only) the open epic run — written at go/no-go, gone at close
  memory/            # index + body; see loop-memory skill
    learnings/_index.md    # triggers — the half read by default
    learnings/<type>.md    # bodies, uncapped, reached by `### L-NNN` anchor
    decisions/_index.md    # + <epic>/item-N.md, durable.md
    solutions/<slug>.md
    epics/<slug>.md  # per-epic knowledge rollup — NEVER archived; outlives the instance
    scratch/         # run.md + adhoc.md — empty at every run end
```

Add `.loop/` to the host `.gitignore` only if the user asks; by default it is
committed so loop history travels with the repo. `.recall-log` is the exception
worth ignoring on its own: it is per-session churn, and the durable record of
what memory changed is the `Recall:` line in the iteration record.

**`memory/` is the half that must be tracked either way**, because the
maintenance contract permits Delete on the strength of "git history is the
archive" — a sentence that is only true of a tracked file. When a project does
ignore run state, git cannot un-ignore a child of an ignored directory, so the
pattern is `.loop/*` + `!.loop/memory/` + `.loop/memory/scratch/`, never
`.loop/`. `loop-reminder` says so at session start when it finds the store
ignored.

**Opting the store out of git** is the project's call: `.loop/config.json` →
`{"memory":{"git":false}}`, or `LOOP_MEMORY_GIT=off` for one shell. It silences
that warning and removes the archive behind Delete, so maintenance demotes
instead — Delete only an entry that would mislead.

**Switching Git Bash off** (Windows, where a `bash.exe` that fails to start
drops whatever it ran): `.loop/config.json` → `{"shell":{"gitBash":false}}`, or
`LOOP_GIT_BASH=off` for one shell. The hooks never use a shell (exec form);
with the switch off `boundary-gate` also refuses the Bash tool, and every
`node "$CLAUDE_PLUGIN_ROOT"/scripts/…` step runs in the PowerShell tool with the
absolute path `loop-reminder` prints at session start.

## Parallel slices — `.loop/parallel.json`

One `.loop/` tracks one active goal, so parallel sub-goals run in separate git
worktrees with a `.loop/` each. **The moment a run fans out, the dispatching
`.loop/` writes the manifest** — it is the only record of where those worktrees
are, and a session that dies mid-flight (a usage limit, a crash) takes the
knowledge with it otherwise:

```json
{
  "slices": [
    {"id": "pmA4", "worktree": "../hiops-wt-pmA4", "branch": "feat/pmA4-migrate-rows",
     "brief": "<path to the brief the slice was dispatched with>",
     "agent_prefix": "critic-a4", "started": "2026-08-18"}
  ]
}
```

Each slice's own `state.json` holds its position; the manifest holds only where
to look. `/loop-engineering:status` renders it, which makes resume a read rather
than a reconstruction. Two rules travel with a fan-out: **name every subagent
with its slice prefix and never reuse a name** (a fresh name is a fresh context,
which is the point of a critic or verifier), and never address an agent across
prefixes. Delete a slice's entry when its worktree merges.

## Epic run — `.loop/run.json`

`/loop-engineering:run` writes this at go/no-go and it is the only record that a
run is in flight. The **run-gate** Stop hook reads it with the epic's
`backlog.md` and holds the session open while an item in `order` is not `done`;
`loop-reminder` reads the same standing at session start so a fresh session
resumes the runner, not just the loop inside it. A run kept only in prose ended
at the first natural place to summarise.

```json
{
  "epic": "agent-usage-statusline",
  "hands_off": true,
  "started": "2026-09-22",
  "order": [1, 4, 2, 3, 5, 6, 7],
  "human_gates": [6],
  "budget": null,
  "done_at_start": 0,
  "nudge": { "key": "2:running@3", "count": 1 }
}
```

- `order` — the topo sort the pre-flight produced; the gate names the first
  item in it whose backlog `Status` cell does not lead with `done`. Absent, table
  order. The leading word of the Status cell is the contract (`done` · `stuck` ·
  `pending` · `designed` · `in-progress`); what follows is commentary.
- `human_gates` — item ids the runner must stop before; the gate goes silent
  when the next item is one.
- `budget` / `done_at_start` — a per-run item cap ("run 3 items then report"):
  silent once `done − done_at_start ≥ budget`. `null` means all pending items.
  Held from the first item on, and once it is spent no new item gets a first
  iteration (Held limits, below).
- `nudge` — the gate's own counter, never the runner's to write: same position
  (item + loop status + iteration) blocked **three** times with no progress →
  the gate lets the stop through and says the runner is halted. Progress resets
  it; a counter the gate cannot write counts as spent.

The gate is silent on every legitimate stop — the one list, which `runStanding`
in `hooks/lib.mjs` implements: a `stuck` row, this epic's loop at `stuck` /
`stopped-*` (a `state.json` naming another epic is a leftover and is ignored), a
human gate next, a spent budget, every item `done`, or the file gone. One
more silence is not a stop at all: while `.loop/.agents-running/<session_id>/`
holds a file younger than 30 minutes, the session ended its turn to wait on a
subagent it spawned (the `agent-track` hook writes one file per running
subagent and removes it on SubagentStop), so the gate exits without a nudge —
at most 20 times at one position (`run.json.silence`, the gate's own counter),
so a marker nobody removes cannot hold the gate silent.
**The
runner deletes `run.json` at epic close and on the user's cancel** — a file left
behind after an archive is harmless (no backlog, no standing) but untidy. The
memory-gate keeps its once-only block per terminal state under a run via
`.loop/.memory-gate-key`, since run-gate keeps `stop_hook_active` true for the
whole hands-off stretch.

**`archive/` is frozen.** A run or epic moved there is a historical snapshot:
never edit it, never update it to match today's code, and never cite it as
authority for current behavior. Knowledge that must stay current belongs in
`memory/` before the archive happens — that is what the memory step at every
stop is for. Reading an archived run to understand what a past run believed is
fine; treating what it believed as true today is the failure the freeze
prevents.

## state.json schema

```json
{
  "status": "designed | running | done | stuck | stopped-max-iterations | stopped-user",
  "run_id": "run-2026-07-29",
  "epic": "your-epic-slug",
  "tier": "small",
  "iteration": 3,
  "max_iterations": 12,
  "confidence_at_design": 96,
  "assumptions": [],
  "confidence_note": "post plan-critic, 7 findings applied",
  "tenth_man_ruling": null,
  "host": "codex",
  "hands_off": true,
  "created": "2026-07-29",
  "updated": "2026-07-29",
  "breaker_thresholds": { "stagnation": 3, "frustration": 3, "noProgress": 5, "plateau": 4, "similarity": 0.85 },
  "breaker_reset_at_iteration": 0,
  "record_contract_since": 1,
  "scope_record": "required",
  "history": [
    {"n": 1, "intent": "scaffold API route", "approach": "minimal Express route + fixture test",
     "verdict": "pass", "kind": "criterion", "error_signature": null,
     "criterion": "GET /api/x returns 200", "criteria_passed": 1},
    {"n": 2, "intent": "add validation", "approach": "zod schema at route boundary",
     "verdict": "fail", "kind": "criterion", "error_signature": "ZodError: expected string, received number",
     "criterion": "POST /api/x rejects bad payloads", "criteria_passed": 1},
    {"n": 3, "intent": "fix schema mismatch", "approach": "coerce numeric ids in schema",
     "verdict": "pass", "kind": "criterion", "error_signature": null,
     "criterion": "POST /api/x rejects bad payloads", "criteria_passed": 2,
     "verifier_agent": "a1b2c3", "scope": {"C2": {"cited": {"src/api/x.ts": "<sha256>"},
     "read": {"src/api/x.ts": "<sha256>", "test": "<sha256>"}}}}
  ]
}
```

**The scope of a pass.** A run marked `"scope_record": "required"` (written by
the design gate) records, on every criterion pass, the files the verdict rests
on. When `loop-verifier` stops, the agent-track hook writes
`.loop/scope/<agent_id>.json`: per criterion block of `goal.md`, the files and
directories its `Done when:` / `Evidence:` / `Sites:` cite (`cited`, keyed by the
block's id, or `#<n>` for an id-less block), and the files and directories the
verifier read — its transcript's Read, Grep, Glob, Bash and PowerShell paths unioned with its
report's `## Files read` (`read`). Each is fingerprinted then: a file as the
sha256 of its bytes, a directory as the sha256 of the sorted
`<relative path>\0<sha256>\n` lines of the regular files beneath it; never the
project root, nothing under `.loop/`, `.git/` or `node_modules/`, never by file
extension; a token that cannot be recorded is listed in `skipped` with its
reason. `loop-record.mjs --verifier-agent <id>` copies `cited` per listed
criterion and the shared `read` into the history entry as `scope`, beside
`verifier_agent`; it refuses a missing, foreign-run, non-APPROVE or already-used
scope file. `scripts/loop-scope.mjs` holds the rules; boundary-gate keeps hands
off `.loop/scope/` and off the marker. An unmarked run records as before.

**The evaluator lock.** While a run is `running`, the implementer cannot
reshape what judges it: boundary-gate refuses a write to `goal.md` and to every
file that a criterion's `Evidence:` field names and that was on disk when the act
phase began, for the main session and every subagent. The act phase begins when
`loop-breaker.mjs` answers CONTINUE on a run that is `designed` or resumed after
a stop: it writes `running`, and so does `loop-record.mjs` on the first record of
a `designed` run. The hook then takes the set once per run into
`.loop/lock.json`, locked itself until the run is `done` or archived.
A goal amended at a stop, which the user opens or accepts (Held limits, below),
adds the files it names for the first time and those whose `Editable:` line is
gone; a file the loop has made for an older citation stays open, and one no
longer named stays locked until it gets an `Editable:` line. A directory in
`Evidence:` locks nothing, so a new test beside a locked one is always open. A
line ``- Editable: `<path>` (<reason>)`` under `## Global boundaries` excepts
one exact path; without a reason, or for `goal.md`, it excepts nothing.
`scripts/loop-lock.mjs list` prints the set and what each line does: what the
goal names before the run starts, the snapshot after. An upgrade in mid-run,
with no snapshot from iteration 0, locks `goal.md` alone.

It stops drift, not a determined bypass. Not covered: a shell write whose path
is built at run time, or made by a script from an earlier command, a formatter,
`git stash`, `git reset --hard`, a branch switch, a recursive copy merged into a
directory that holds a locked file, a write behind a `mkdir`, `cp` or `rsync`
that failed though what it reads is there and its target has room, so that the
`cd` after it never ran, a `cd` to a directory that a program other than `rm`,
`mv`, `find`, `xargs`, `chmod` or `git clean` took away, a `../` after a `cd` to
a path built at run time, a `cd` to a wildcard, to `~-/x` or `~+/x`, through a
link with `-P`, through a link the same command makes, or by `cd -` in a shell
of its own, a write in a `trap`, in a function called after a `cd`, or behind
`env -C`, a path a PowerShell pipe hands over, `find -exec`, `xargs`, or code
piped into a shell or an interpreter; a write tool the hook's matcher does not
name (an MCP server's); a command longer than 200,000 characters or not read
within its few seconds; a file under `Do not touch:` that is not locked too,
held against the edit tools only, never against a shell write; the evidence
while the status is off `running`, by a stop the loop records itself or by a
hand edit; a scope file, and with it an acceptance, that a script writes;
`lock.json` itself once the run is `done`; on a run that is not held (Held
limits, below) `goal.md` at a stop, any edit of `state.json`, and `lock.json` at
`stopped-user` or once `state.json` is gone; and a project's own agent named
`loop-verifier`, whose word counts like the plugin's. An approval is bound to a
file's bytes when the verifier stopped, not to what it looked at. The forms that
are covered are data: `fixtures/loop-lock/`.

Where it cannot follow the shell it refuses, harmless or not. A write to a name
the project has locked counts as one in the project after a `cd` to a place only
the run knows (`$1`, `$(…)`) or in the condition of an `if` (`if cd <dir>; then
…`; write `cd <dir> || exit 1`), and after any `cd` in a command that also runs
`eval`, `source` of a file other than `activate`, `nvm.sh` or `.env`, an alias,
a trap on anything but `EXIT`, a `case` beside a `$(…)`, or a function that
moves the shell. Give that write an absolute path, or make it in a command of
its own.

**Unlocking a file.** After a refusal, change the implementation. A locked file
that itself has to change goes through one iteration whose reason a verifier
accepted:

1. **Ask.** The verifier's payload names the file and the reason under
   `## Unlock`; the iteration record carries them on its `Unlock:` line.
2. **Accept.** The verifier answers under `### Unlock`, the last section of its
   message: ``- `<path>`: accepted — <why>`` or ``refused — <why>``. agent-track
   copies the answer into its scope file, the one place the recorder takes it
   from.
3. **Open.** `loop-record.mjs --verifier-agent <id>` opens each file both asked
   for and accepted, until the next record; `loop-lock.mjs list` prints it as
   `opened`. A stop in between shuts `goal.md` on a held run (Held limits,
   below). It says on stdout what it did not open and why. The answer serves the
   record that comes next, once. The record may carry any verdict, but for one
   case: a file already changed with no reason is asked for by a record that is
   no pass on it, and the pass is the one after.
4. **Judge.** The next record, whatever its verdict, locks the file again as it
   then is. If it changed, every criterion whose `Evidence:` cites it (for
   `goal.md`: whose text changed, or all when any other text of it did; for a
   file no criterion is found to cite: all) is stale until a pass names it with
   a verifier that returned APPROVE on the file as it now stands. Until then
   `done` is refused, and `loop-lock.mjs list` prints a `changed` line with the
   accepted reason and where `lock.json` keeps the text from before. That text
   is kept only of a file that was still the snapshot's as it was opened, is
   UTF-8, and (but for `goal.md`) is no longer than 200,000 bytes; else the line
   says to compare with version control.

While a file is open, any pass needs a verifier that approved that file as it
is. A pass is refused, too, when `goal.md` or a file it rests on changed since
the run began with no accepted reason. `--status done` is refused in both cases.
As a stopped run goes on, a locked file found changed is taken in as it is, with
the same staleness and no accepted reason; one that was open stays open, on the
reason it has, but for a `goal.md` that lost a criterion or changed its
boundaries, and a file that a `Do not touch:` line covers by then. On a held run
a `goal.md` that reads otherwise, an accepted reason or not, goes on only once
the user has opened or accepted it (Held limits, below), and is shut then. No
reason opens `state.json`, `lock.json` or a file under `Do not touch:`, or
anything at all once `goal.md` has changed without one; and inside an open
`goal.md` none covers a criterion dropped or `## Global boundaries` changed. All
but the first two are the user's, at a stop: a file under `Do not touch:` is
open then, and `goal.md` goes by Held limits, below.

The recorder, not the loop, ticks in `goal.md` the criteria a pass names. When
the file cannot be written, the tick waits in `state.json` under `unticked`, and
the next pass that names a criterion makes it if the text it is owed to still
reads the same; in a `goal.md` that is not UTF-8 it ticks nothing. A tick says
that a pass once named the criterion: the recorder takes none off when the text
or the evidence changes later, and it is `done` that asks whether the pass still
stands. A run with no `lock.json` (hooks off, Codex) records an `Unlock:` line as text and
refuses nothing for it.

**Held limits.** What decides when a run has to stop is the user's, not the loop's:

| Held | From | Until |
|---|---|---|
| in `state.json`: `max_iterations`, `breaker_thresholds` (and `breaker`), `breaker_reset_at_iteration`, `iteration`, `history`, `record_contract_since`, `run_id`, `host` | the breaker's first CONTINUE on the run, or the first record of a `designed` one | the run is `done` or archived |
| `goal.md`, through every stop | the same | the same |
| an epic's item cap: `budget` and `done_at_start` in `run.json` | the first item that begins under it, or the user's `set --cap` | the epic is archived, or the user takes the cap away |

The breaker writes what is held into `.loop/limits.json`, the cap into
`.loop/cap.json`; the recorder moves the first with each record. While a run is
held (the cap: between two items too), boundary-gate refuses to the main session
and to every subagent an edit that changes a held value, a shell command that
writes `state.json` or `limits.json` (once an epic has a cap, `cap.json` too,
and that epic's `run.json` while it is there: one made anew is compared by the
breaker), and an edit or a command that switches the hooks or this plugin off in
Claude Code's settings. Every other field but the markers (`limits_record`,
`scope_record`) is open to the Edit and Write tools: write `status` with them,
all but `done`. A held value that was changed all the same is `limits-changed`:
the breaker stops before it counts anything, and neither the recorder, `done`
nor `loop-close.mjs close` writes, until the user has accepted it or it reads as
held again. On a `done` run boundary-gate lets go; the others compare until it
is archived. The archive files such a run and says so. `goal.md` is compared
while the status is a stop: under a `running` written by hand it is the
evaluator lock that refuses the pass and `done`.

The user changes one with a command that boundary-gate refuses to you:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-limits.mjs" show        # yours too, in a command of its own: the run, each held cap, what was changed, and why
node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-limits.mjs" set --max-iterations <new> --reason "<why>"
node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-limits.mjs" set --threshold <name>=<number> --reason "<why>"
node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-limits.mjs" set --reset-breaker --reason "<what changed>"    # the failure and plateau counters start from here
node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-limits.mjs" set --cap <items from now> --epic <slug> --reason "<why>"   # "none" takes the cap away
node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-limits.mjs" open-goal --reason "<why>"                       # at a stop: you may edit goal.md until the run goes on or a record is made
node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-limits.mjs" accept      # what was changed in another way is held from now on
node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-limits.mjs" restore     # what is held is written back
```

No word sets `iteration`, `history`, `record_contract_since`, `run_id` or
`host`: `accept` takes one that the user changed by hand. `accept` alone answers
a `limits.json` that is gone, once `iteration` and `history` agree; `restore`
alone answers a count that disagrees with `history` while `limits.json` is
there, and a `goal.md` that is gone.

When a value has to change, tell the user why and show them the line, with the
angle brackets filled in. A stop or a refusal that such a line answers prints
it, for this project; show that one then. They type it with a leading `!`, or in
any terminal. Then run the breaker: it is what lets the run go on. A `goal.md`
changed at a stop is judged again wherever its text differs.

It stops drift, as the evaluator lock does, and a shell write can hide from it in
the same forms. Not covered besides:

- a script that rewrites `state.json` and `limits.json` together; the command
  run from a copy or a script an earlier call made, from code in another
  language that comes as a heredoc or names no `node`, or as a quoted text piped
  into a shell;
- a Claude Code started anew with `LOOP_HOOKS_OFF` or `--settings`, `claude
  plugin marketplace remove`, the CLI run by `npx`, an edit of this plugin's own
  files, and the switches while the held run is in another worktree;
- a record made after the breaker's stop: the recorder does not ask the breaker,
  and the new entry can take a counter back under its threshold;
- an edit of `state.json` in a project inside the session's own, a worktree or a
  fixture: there the breaker alone stops on it;
- the cap across parallel worktrees, each with a `.loop/` of its own; in a run
  that names no epic in `state.json` or `goal.md`; in one that was made
  `running` by hand or recorded at a stop before it began; after a `done` row of
  the backlog is taken back; and with a `cap.json` that is gone or torn, when
  the one in `run.json` counts;
- any limit of a run that began under an earlier version or by a hand-written
  `running`, or whose `iteration` and `history` disagreed before it was held:
  the breaker holds it as it next lets it go on, once the two agree;
- Codex (`codex/runtime.md`).

`restore` brings a `state.json` that is gone back as the breaker or the recorder
last kept it: what was written into it by hand since is lost.

**Hidden criteria.** The files under `.loop/hidden-criteria/` are criteria the
implementer works without. While a run is `running` and one is there,
boundary-gate refuses a call that would show it (Read, Grep, Glob, Bash,
Monitor, PowerShell), for the main session and every subagent but a
`loop-verifier`, and an edit-tool call that would change it, for everyone.

A goal has them when the user asks (`/loop-engineering:design`, Step 2). One per
line, in any `.md` file there, further lines of it indented; what is not of this form
is judged with every criterion, and `loop-lock.mjs list` names its line:

```markdown
- H1 (C2) — <a further condition of C2's Done when:, checkable by a command>
```

`loop-verifier` judges H1 with C2: missed, C2 is not met and the REJECT quotes it.
Eight words in a row of one, all of a shorter one, are refused where `goal.md`, and
`prompt.md` as it was when the run began, do not say them too: by the recorder in the
record, in each of its flags and in the `--dimensions` file; by boundary-gate in the
prompt and the description of a verifier's Agent call and in the payload file that
prompt names (a `.md` or `.txt` file called payload or brief, or one with a `Target
criterion` heading, of at most 2 MB). Name the criterion by its id. One of fewer than three words is not
held, and `list` says so.

`lock.json` keeps each file's sha256 and none of its text (what stands in a
file or a directory whose name starts with a dot is no criterion). From a change made after the run began, no pass and no
`done` is recorded, until the user stops the run and it is resumed, with every
criterion judged again. The archive takes along the files the run was judged by, so a
later item's close does not judge them again, and leaves one written after the run was
done: it is the next goal's.

A search over a directory above them is such a call. Leave the directory out:
`!**/hidden-criteria/**` as the last term of Grep's `glob`, `-g
'!**/hidden-criteria/**'` as the last glob of `rg` (`--iglob` for `-g` when the
command has one), `--exclude-dir=hidden-criteria` for `grep`. Do the same for a search these texts prescribe when it starts at the
project root: the debug tag's, a `Sites:` grep over `.`. A shell command that only
spells the path in a text is refused too; such a text goes into its file with
the Write tool.

It stops a read by accident or habit, not a determined one. Not covered: a path
built at run time or piece by piece (`D+=…`), read from a file or found by
another command (`find -exec`, `xargs`, a loop over `ls`), or that a PowerShell
pipe hands over; a program in a variable, options or a path in one the command
does not set, sets in a subshell, or takes from the shell (`$OLDPWD`, `~+`), or in
an argument of a function or a script (`$1`, `$@`); a `cd` later in the body of a
loop; a wildcard in the text given to `sh -c`, or under a shell option that lets
it take dot names (`dotglob`, `globdots`); a command handed to a shell as its
input, set by `trap`, run by `coproc`, or started from inline code (`node -e`); a
recursive program other than `grep` and `rg`; a script made earlier; a copy or an
archive of the whole `.loop`, read later; what git prints, from its own store or
with `--no-index`; an MCP server's read tool; a ripgrep config file
(`RIPGREP_CONFIG_PATH`) that adds `--hidden`; a command longer than 100,000
characters or not read within its few seconds; the verifier's own transcript and
its message, where a refused criterion may be quoted; a status off `running`,
the engine's own `stuck` too; and a project's own agent named `loop-verifier`.
What is refused and what passes is data: `fixtures/hidden-criteria/`.

**When `done` may be written.** `done` is written by `node
"${CLAUDE_PLUGIN_ROOT}/scripts/loop-record.mjs" --status done`, and every point
that writes or acts on it — the recorder, `loop-close.mjs close`,
`loop-archive.mjs run` and `epic`, boundary-gate, run-gate, memory-gate — asks
`doneCheck` in `scripts/loop-scope.mjs`, which refuses when a criterion is
unsatisfied: its latest `kind: criterion` verdict is `inconclusive` (every run;
an `inconclusive` entry before `record_contract_since` changes nothing, as the
breaker reads it), or — on a marked run (the marker, or a history entry carrying
`scope`) — its latest `kind: criterion` verdict is `fail`, no pass names it, or
a file or directory in its latest pass's `scope` no longer has the recorded
fingerprint (missing, changed, or past the size caps). It refuses on any run,
too, while a locked file is open or a criterion waits for a changed one to be
approved; the recorder, `loop-close.mjs close` and boundary-gate also refuse a
locked file that changed with no accepted reason and, on a marked run, a
review-fix that passed after the review gate was last recorded (`loop-review`,
Step 6). A pass of any kind satisfies the criteria it names; a review-fix `fail`
or `inconclusive` revokes nothing. Only `cited` and `read` are re-checked —
`skipped` tokens never are. A refusal names criterion and file and writes
nothing. One that says `limits-changed` is the user's to answer (Held limits,
above), and takes no iteration. One for the review gate alone is answered by the
gate: the review it names, recorded with `--review-gate`, which is no iteration.
Any other is answered by **re-verification**: a fresh `loop-verifier` whose
payload names each refused criterion, its pass recorded `--kind review-fix
--verdict pass --criterion <the ids its report marks met> --verifier-agent <id>`
(the plateau counter ignores review-fix entries), whose scope replaces the stale
one; then the review gate again when one is on record, and `--status done`. A
verdict record on a `done` state the check refuses writes `running` and says
why. An unmarked run closes as before, apart from the `inconclusive` rule and
the locked files.

**`scripts/loop-record.mjs` alone adds to `history`;** the user's `restore`
writes the held one back. The recorder refuses a verdict outside the enum, a
record the iteration-record format below refuses, an `iteration` that disagrees
with `history`, and any `.recall-log` ID the record never accounts for — then
empties that inbox last, so a crash between the two leaves the IDs to be
answered again rather than lost.

`confidence_at_design` is the **number** the design gate closed at (min across
dimensions). Under 95 it must be paired with `assumptions` — the numbered
assumptions standing in for the answers the interview never got — or the breaker
refuses to start the run. Prose belongs in `confidence_note`.

`tenth_man_ruling` is the `decisions/` ID of the user's ruling on a tenth-man
dispute past two open rounds (REVISE or REJECT; design Step 2.5) — the only way
past them in an interactive run, and filled only from the user's words. Absent
otherwise. Under `--hands-off` the tenth-man-arbiter rules instead, as a
code-written record `.loop/critique/a<N>.md`, never as a state field.
`host` is present only on Codex, where no hook exists and a relayed critique
record is the only kind; `hands_off` only in a worktree slice of a hands-off
run, which has no `run.json` of its own.

`record_contract_since` is the iteration from which the recorder owned this file.
The breaker coerces older free-text verdicts with a warning naming each, and
refuses anything at or after it that still misses the enum.

`epic` is present only on an epic-driven run (the design gate writes it from
`active-epic`); it is how `loop-archive.mjs prune` knows an archived run's epic
is itself already archived and retires the run with it.

`breaker_thresholds` holds **thresholds, never counters** — the breaker recomputes
counters from `history` on every run, so there is nothing there to reset. Writing
zeros to mean "counters cleared" makes every `counter >= threshold` compare true
and stops a brand-new run on its first check; the breaker now refuses any
non-positive value in favour of the default and says so on stderr. The counters
are cleared by `breaker_reset_at_iteration`, which the user sets (Held limits,
above). The former spelling `breaker` is still read; setting both warns and
prefers `breaker_thresholds`.

`criteria_passed` = how many success criteria are verifier-APPROVED after this
iteration. It is what lets the breaker see a **plateau** (verdicts keep passing
while this number stays flat: busy, not progressing), a death that failure
counters structurally cannot detect.

`kind` says what the iteration aimed at, and only the plateau counter reads it:

| `kind` | The iteration | Plateau |
|---|---|---|
| `criterion` | aimed at a success criterion | counted |
| `review-fix` | closed a review-gate finding | stepped over |
| `bookkeeping` | records, archives, memory | stepped over |

While review-gate fixes run, the criteria count is flat by construction. Counting
that as a plateau punishes the thorough gate and rewards the shallow one — a real
run tripped `STOP (plateau)` at the close of a goal whose every criterion was
already verifier-approved. The failure chain ignores `kind` entirely: a
review-fix that fails is a failure like any other.

The breaker is evaluated from `history` alone — `approach` and `error_signature`
exist precisely so it and the "already tried" injection never re-read an
iteration record.

**Verdict mapping** (the verifier speaks a four-way vocabulary; records store
it as): `APPROVE → pass` · `REJECT → fail` · `INCONCLUSIVE → inconclusive` ·
`ESCALATE_HUMAN → escalate`. An inconclusive round ticks nothing — not even a
criterion the same message found met — records the previous `criteria_passed`
and continues the loop (its counting is in Stop conditions below).
A mixed verdict maps to its **worse** half, REJECT over INCONCLUSIVE over
APPROVE: a verifier that approved four criteria and rejected one is `fail`,
because the rejected criterion is what the next iteration owes. `escalate` entries stop the loop but are **excluded** from
stagnation / frustration / no-progress counting — an unverifiable attempt is not
a failed approach.

## Iteration record format (`iterations/NNNN.md`)

```markdown
# Iteration NNNN — <one-line intent>
- **Goal criterion targeted:** <which success criterion this advances>
- **Injected:** <what shaped this iteration's context: memory entries recalled
  (by tag/slug), the "already tried" block, any breaker ADVISORY carried in,
  the compiled brief — or "none">
- **Recall:** <every ID in .loop/.recall-log, each `applied (what it changed)` or
  `dismissed (why it does not apply here)` — or "none injected">
- **Actions:** <what was done, files touched>
- **Delegated:** <agent> — <task> — <outcome>   (or "none")
- **Verification:** <exact command(s) the verifier ran>
- **Evidence:** <trimmed command output proving the verdict>
- **Sweep:** <the payload's `## Sweep` on this one line, hits separated by `;` —
  when a targeted criterion carries `Sites:` or the iteration is a review fix;
  see Sites and Sweep below>
- **Unlock:** `<path>` (<reason>); … — the locked files this record asks to open
  for the next iteration, each path in backticks; or "none" (Unlocking a file,
  above)
- **Verdict:** pass | fail | inconclusive | escalate — <reason>
- **Learning:** <one line for memory, or "none">
- **Next:** <what the next iteration should do>
```

`loop-record.mjs` refuses a record missing **`Goal criterion targeted`,
`Injected`, `Recall`, `Actions`, `Verification`, `Evidence` or `Verdict`** —
the seven a later reader cannot reconstruct from `state.json`. `Delegated`,
`Learning` and `Next` are narrative: requiring them turns a record into a form.
It also refuses a `--criterion` that the record's own criterion line does not
name, because state counting one criterion while the record grades another is a
mismatch nothing downstream can see. And it refuses a record that owes a
`Sweep:` line and lacks one, or whose line classifies no hit — at least one
`file:line` followed by `fixed`, `held` or `not-this-class` (a bare `fixed`,
`none`, `n/a` or `TBD` are all refused) — owed on every
review fix and on any record whose `--criterion` names a `goal.md` block that
carries `Sites:` (Sites and Sweep, below). When
`goal.md` carries `Sites:` and `--criterion` matches no single block, it refuses
rather than guess whether the sweep is owed.

## Sites and Sweep — fix the class, not the instance

A criterion whose rule is universal ("never", "every", "all", "any") names the
places the rule must hold, so the verifier checks every site and not only the
one the implementer fixed. A rule that lives only in memory gets recalled,
marked applied, and skipped at the sibling site next to the fix; a line the
verifier re-runs does not.

**`Sites:`** sits under the criterion in `goal.md`, written at the design gate:

```markdown
      Sites: `grep -rnE '<pattern>' <path>` → <n> hits at design:
        <file:line:matched text>
        <file:line:matched text>
```

One grep per criterion, written once: a criterion carries at most one `Sites:`
line, and a second grep is a second criterion. The grep is one plain command —
no `;`, `&&`, `$(`, backticks, or pipe into another command (`|` inside a quoted
pattern is regex alternation and stays).
A **module** is the first two path segments of a hit's path when it has more
than two, else its first (`commands/`, `skills/loop-engine/`, `src/billing/`);
the tier routing below rounds on it. The hit list is
the grep's own `-n` output, pasted, so each hit keeps its text; it is what the
design saw, and a hit that appears later is visible as new. When no grep
can enumerate the sites, write `Sites: none (<reason>)` instead: the omission
stays visible, the tenth man attacks the reason, and the criterion is exempt
from the design-time sweep — a review fix on it still sweeps its own grep.

**`## Sweep`** is a block in the verifier payload, written onto the record's one
`Sweep:` line with its hits separated by `;` — the recorder reads that line
only. It is required when a targeted criterion carries a `Sites:` grep, and on
every review fix — a review fix on a criterion without one (no `Sites:`, or
`Sites: none`) writes its own grep for the defect's shape.

```markdown
## Sweep
Sites: `<the grep: verbatim from goal.md, or the review fix's own>`
- <file:line> — fixed (<what changed>)
- <file:line> — held (<why it already satisfies the rule>)
- <file:line> — not-this-class (<why the rule does not reach this line>)
```

The grep's live hits and the design-time hits each get one line. A design-time
hit that has moved is written at its live number, with the design number in
its reason (`was :160`); how the verifier matches it is check 9's.
`fixed | held | not-this-class` is the whole vocabulary, and each carries its
reason. The verifier re-runs the grep itself — where it takes it from is its
check 9.

## Iteration discipline

- One iteration = one small increment with its own verification. If an increment
  can't be verified on its own, it's too big — split it.
- **Maker/checker split**: the implementer never grades itself. After acting,
  delegate the verdict to the `loop-engineering:loop-verifier` agent — invoked
  as `Agent(subagent_type: "loop-engineering:loop-verifier", ...)` — (fresh
  context, reject-by-default, four-way verdict `APPROVE | REJECT | INCONCLUSIVE | ESCALATE_HUMAN`).
  The verifier runs the verification commands itself — the implementer's claim
  that tests passed is not evidence.
- Verification is evidence-based: command output, test results, build status.
  "Looks correct" is not a verdict. Success criteria must be deterministic and
  measurable (tests passing, a score threshold, a count reaching zero) — the
  design gate is responsible for producing them in that form.
- A **fail (REJECT) verdict is normal** and does not stop the loop; it becomes
  the next iteration's intent — with a *different* approach.
- **Context-visible ⟺ recorded.** Anything that reached the model and shaped
  this iteration — a recalled memory entry, the already-tried block, a breaker
  advisory, the compiled brief — goes on the `Injected:` line. A run whose
  records show what was done but not what the agent was told cannot be debugged
  afterwards: the wrong output looks inexplicable when the wrong input is
  invisible. Recording the injection is also what makes a bad memory entry
  traceable to the iteration it misled.
- **Recalled ⟺ judged.** `Injected:` records what arrived; `Recall:` records what
  became of it. Every ID the hook logged is `applied` or `dismissed` with a
  reason — a dismissal is a real judgement and the cheap half to write, while
  silence is indistinguishable from never having read the entry. The dismissal
  reasons are also what the memory command's hit-rate pass reads to find a
  trigger that over-matches.
- **"Already tried" injection**: every iteration's prompt context must start
  from `state.json.history` — list what was already tried and what failed, and
  do NOT repeat a failed approach unchanged. This is the loop's short-term
  memory between iterations.
- **Every delegation is a composed brief.** No `Agent()` in this plugin is
  spawned from an ad-hoc sentence: the payload is Template N from the
  `loop-engineering:prompt-craft` skill (absolute project root, one deliverable,
  inputs as paths, forbidden actions, output contract, stop conditions) and
  passes that skill's six-point lint first. A subagent's context is fresh and
  its turn is single; an omitted field is not a gap it will ask about.
- The loop is **resumable**: on start, always read `state.json` + the last
  iteration record; never redo completed work, never trust memory of a previous
  session over the files.

## Stop conditions — the circuit breaker (all explicit and bounded)

**The breaker is code, not a prompt.** Run it before every iteration:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-breaker.mjs"   # 0 continue · 2 stop · 1 state error
node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-breaker.mjs" --context   # "already tried" block
node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-record.mjs" --help       # the only script that adds to history; a pass takes --verifier-agent <id>
```

It reads `state.json.history` and decides deterministically — an instruction a
model can drift from becomes a check it cannot. Exit `2` is final: record the
printed reason and `status`, then stop. The table below documents what the
script implements (thresholds per loop in `breaker_thresholds`; the counters
start again where the user resets them, Held limits above):

**Ownership matters:** the script decides only the ⚙ rows; the others are the
model's to detect — the script echoes `status` but will happily say CONTINUE on
a goal that is already met.

| Condition | Owner | Detection | status |
|---|---|---|---|
| Goal met | model | every criterion verified APPROVE with evidence → run the Review Gate, then `done` | `done` |
| Iteration budget | ⚙ script | `iteration >= max_iterations` (default 12) | `stopped-max-iterations` |
| **Stagnation** | ⚙ script | same error/failure reason 3 consecutive iterations | `stuck` |
| **Frustration** | ⚙ script | same *action* attempted 3 consecutive iterations (even with different errors) | `stuck` |
| **No progress** | ⚙ script | 5 consecutive fails or `inconclusive` rounds with no pass in between | `stuck` |
| **Plateau** | ⚙ script | `criteria_passed` flat for 4 `kind: criterion` iterations despite passing verdicts | `stuck` |
| **Unreadable record** | ⚙ script | a verdict outside the enum at or after `record_contract_since`, or a sub-95 design gate with no assumptions | exit `1` — fix the record |
| **Tenth man pending** | ⚙ script | iteration 0 of a `medium`/`large` goal (no tier rounds up), or of any goal under a hands-off `run.json` or `hands_off` state, whose latest `.loop/critique/` record for `run_id` is not an APPROVE of the current goal.md + design.md (`design_hash`) captured by the hook (or recovered from the critic's transcript by `loop-critique.mjs recover`, `source: transcript`) — `source: relay` counts only with `host: "codex"`. Two open rounds (REVISE or REJECT) pass only when `tenth_man_ruling` names a `decisions/` heading written after the last of them — or, under hands-off, when the latest tenth-man-arbiter ruling is a PROCEED of the current design captured by the hook (its deferred count is printed as a warning); a REDESIGN stops the item as `stuck — redesign` | exit `1` — get the critique, the ruling, or the redesign |
| **Limits changed** | ⚙ script | a held value reads otherwise than the recorder or the user's command left it (Held limits, above); asked before anything is counted | `stuck` |
| **Cap spent** | ⚙ script | the epic's item cap is spent and this run has not begun | stays as it is |
| **Advisory** | ⚙ script | any counter one short of its threshold | none — prints `ADVISORY`, exit stays `0` |
| Verifier escalation | model | verdict `ESCALATE_HUMAN` (environment problem, risky change) | `stuck` |
| User cancel | model | user says stop | `stopped-user` |

**Budget policy — one raise at most, by the user.** `max_iterations` may be
raised once per item, and only by the user, who types the raise (Held limits,
above: once a held run was raised, `set` raises it again only with `--again`);
under `--hands-off` the raise is written at the item's design gate as a numbered
assumption in its `goal.md`, never at the cap and never by the runner on its
own. At the cap the breaker's `stopped-max-iterations` still ends the
iterations. An item whose criteria are all verifier-APPROVED then still closes:
its review gate runs, the gate's open findings become flags (the active epic's
`epic.md` flags) instead of fix iterations, and the close step runs: `node
"${CLAUDE_PLUGIN_ROOT}/scripts/loop-record.mjs" --status done`, and in an epic
`loop-close.mjs` writes `done` on the backlog row — a refusal at the cap (the
done check's included, "When `done` may be written" above; not the review gate's
nor a `limits-changed`, which take no iteration) has no iteration left to fix or
re-verify, so the loop stops `stuck` with the row `stuck`. An item with any
criterion not APPROVED stays `stopped-max-iterations`.

No-progress is the backstop for thrashing where every attempt fails
*differently* — five distinct errors from five distinct approaches — which
stagnation and frustration both miss. `escalate` entries count toward none of
the three. An `inconclusive` round — the verifier could neither pass nor fail
the criterion — counts toward no-progress and the iteration limit and toward
nothing else: stagnation and frustration step over it, the plateau window
ignores it, and it carries the previous `criteria_passed` unchanged
(`loop-record.mjs` refuses any other count). It never stops a run by itself;
a run of them stops through no-progress.

**Bookkeeping passes are transparent to the failure chain.** A passing iteration
that closed no criterion (`criteria_passed` did not rise) neither counts as an
attempt nor resets one: `fail → tidy the records → fail` still reads as two
consecutive failures. Recording work is not progress, and it must not be able to
launder a stuck loop by resetting the counters. The rule is derived from
recorded state, not declared: fails are never transparent, so nothing is gained
by labelling a failed attempt as bookkeeping, and entries written before
`criteria_passed` existed keep their old behavior. `--context` marks such
iterations `[bookkeeping]`, and the CONTINUE line counts them.

**One counter short of a threshold prints an `ADVISORY` and exits `0`.** The loop
gets exactly one warning it can still act on — change the approach, target a
criterion directly, split the increment — before the breaker takes the decision
away. Carry the advisory into the next iteration's context and record it on the
`Injected:` line; an advisory that only appeared in a terminal changed nothing.
An advisory never stops a run: a nudge that can halt the loop is a stop
condition wearing a disguise, and the stop conditions are the table above.

**Escalation is not a free exit.** `escalate` entries are excluded from every
counter (an `inconclusive` round is not: it is the counted way to say a check
could not decide), which makes an unjustified ESCALATE_HUMAN the cheapest way to launder a
stuck loop. The verifier owes a proof block — command, exact error, the retry it
already tried, and the fact that makes the failure environmental rather than
behavioral — and a verdict without it is a REJECT. The same applies to a reset of
the breaker: it is the user's, with what changed as its reason (Held limits,
above), and that reason goes into the next iteration record too.

The script handles signature normalization for you (timestamps, hex addresses,
paths → basenames, numbers → `#`) so "the same error" means the same signature,
not identical text; approach similarity is trigram Jaccard raised by containment
at a 0.85 threshold, so a reworded retry still counts.

**On `stuck`, diagnose before asking.** Don't hand the user a bare "what should I
do?" — present **2–3 competing hypotheses** for why the loop is stuck, each with
evidence for and against drawn from the iteration records, and your recommended
probe. The user picks a direction in seconds instead of re-deriving the situation
from raw history. Record exactly what was tried and why the breaker fired; never
silently keep burning iterations.

## Tier routing — how much process a goal pays

Every goal carries a **tier** (assigned by `epic-planner` for backlog items;
self-assessed at the design gate for standalone goals — when in doubt, round up):

| Tier | Fits | Design gate | Tenth-man | Review gate |
|---|---|---|---|---|
| `trivial` | config change, copy edit, one-liner | abbreviated (confirm criteria only) | skip (visible) | correctness only |
| `small` | single-file feature/fix | full | skip if its conditions hold | correctness + spec fidelity (+security if triggered) |
| `medium` | multi-file feature | full | full | all triggered dimensions |
| `large` | architectural / cross-cutting | full | full | all triggered dimensions + simplification always |

Under a hands-off `run.json` every tier faces the tenth man; the breaker reads
both rules (Tenth man pending, below).

One line of process discipline: a config tweak must not pay the cost of a schema
migration — and a schema migration must never sneak through on a config tweak's
paperwork. Tier is recorded in `state.json` (`"tier": "medium"`) and in the
backlog row; disputes round up.

**Sites round the tier up.** When `epic-planner` proposes a row, or a standalone
design gate self-assesses, a goal with a criterion whose `Sites:` hits span two
or more modules, or whose `Done when:` is universal (both defined in Sites and
Sweep, above), is at least `medium`; `Sites: none (<reason>)` counts as carrying
`Sites:`. A `trivial` or `small` goal with no `Sites:` line keeps its tier, and a
backlog row already planned keeps its tier — a rule change never re-prices work
already signed off.

Every stop — including failure stops — triggers the memory compounding step
(`loop-engineering:loop-memory` skill), a **post-run critique** (false starts, noise, and exactly
ONE change to improve the next run), and a final status visualization.
