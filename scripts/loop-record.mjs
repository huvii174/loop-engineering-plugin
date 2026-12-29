#!/usr/bin/env node
/**
 * loop-record — write one iteration into .loop/state.json.
 *
 * The record is code, for the same reason the breaker is. A loop that writes its
 * own history in prose and then asks a script to count it has two contracts and
 * keeps only one: a real store held 37 of 311 history entries outside
 * the enum below, including two consecutive verifier REJECTs recorded as
 * `"verifier: REJECT (criterion 3) / APPROVE (1,2,4,5)"`. The stagnation counter
 * that exists to catch exactly that streak read it as zero. This script is the
 * one writer, so the verdict the counters read is the verdict that was meant.
 *
 * The enum is `pass|fail|escalate|inconclusive`. `inconclusive` is a verifier
 * round that could neither pass nor fail the criterion: it satisfies nothing,
 * so it must carry the `criteria_passed` of the last entry that recorded one
 * (0 when none did) — a round that decided nothing cannot move the count
 * either way. The breaker counts it toward the iteration limit and the
 * no-progress chain only.
 *
 *   node loop-record.mjs --verdict pass --kind criterion --criterion C3 \
 *     --criteria-passed 4 --intent "…" --approach "…" [--signature "…"]
 *
 * Exit codes:
 *   0  recorded — state.json updated, .loop/.recall-log emptied
 *   1  refused  — nothing written; stderr says what to fix
 *
 * Refusing beats writing something the breaker will misread later, so this
 * script fails CLOSED where the hooks fail open: a hook that breaks must not
 * block a user, while a recorder that breaks must not leave a half-written
 * history behind. Every check runs before the single write.
 *
 * What it refuses:
 *   - a verdict outside the enum, or a `kind` outside criterion|review-fix|bookkeeping
 *   - a missing or unparseable state file, or one whose `iteration` disagrees
 *     with `history` (the mismatch 27 of 75 archived runs carry)
 *   - an iteration record file that does not exist, or that lacks a section in
 *     REQUIRED_SECTIONS (the list, with why each is required, is below)
 *   - a `.recall-log` ID the record's `Recall:` line never accounts for
 *   - a missing `Sweep:` line, or one that classifies no hit, where one is owed:
 *     every review fix, and any record whose --criterion names a goal.md block
 *     carrying `Sites:` (see sweepRequirement)
 *
 * The recall reconciliation is the half no gate could do before. `.recall-log`
 * is an inbox: the recall hook appends every injected ID, and Record empties it
 * once each one is marked applied or dismissed. Checking that here — against the
 * record about to be committed — is what makes emptying it safe, because the log
 * is cleared only after the accounting that replaces it is on disk.
 */

import { readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { criterionBlocks as goalBlocks, criterionKeys, criterionList, criterionName, currentPrint, doneCheck, formatProblems, addGate, ID_PATTERN, isMarked, LINES, Scope, scopeFile, snapshotOf } from './loop-scope.mjs';
import { capText, changedText, followsText, hold, LIMITS_MARKER, limitsChanged, limitsOf, pastCap, readState, recordedGoal, saveState, wayBack } from './loop-limits.mjs';
import { addChanged, keepLock, openWords, repeatsHidden, settle, criteriaText, ticked, unlockAsked } from './loop-lock.mjs';

const VERDICTS = ['pass', 'fail', 'escalate', 'inconclusive'];

/**
 * `kind` says what an iteration aimed at, and only the plateau counter reads it.
 *
 * - `criterion`   — aimed at a success criterion; the plateau counter reads it.
 * - `review-fix`  — closed a review-gate finding. The criteria count is flat by
 *                   construction while these run, so counting them as a plateau
 *                   punishes the thorough gate and rewards the shallow one.
 * - `bookkeeping` — records, archives, memory. Already transparent to the
 *                   failure chain via `criteria_passed`; named here so the
 *                   intent is on the record rather than inferred from a number.
 *
 * The failure chain ignores `kind` entirely: a review-fix that fails is a
 * failure like any other.
 */
const KINDS = ['criterion', 'review-fix', 'bookkeeping'];

// ------------------------------------------------------------------- arguments

function parseArgs(argv) {
  const args = argv.slice(2);
  const out = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const key = a.slice(2);
    if (key === 'dry-run') { out.dryRun = true; continue; }
    const value = args[i + 1];
    if (value === undefined || value.startsWith('--')) { out[key] = true; continue; }
    out[key] = value;
    i++;
  }
  return out;
}

const USAGE = `loop-record — write one iteration into .loop/state.json

  --verdict pass|fail|escalate|inconclusive   required
  --kind criterion|review-fix|bookkeeping   required
  --intent <text>                  required — one sentence
  --criteria-passed <n>            required — verifier-APPROVED criteria after this iteration
  --criterion <id>[,<id>…]         which criterion this aimed at (omit for bookkeeping);
                                   on a pass, every criterion the verifier approved,
                                   comma-separated. An id-less criterion is '#<n>'
                                   (its position; quote it — an unquoted # starts a
                                   shell comment)
  --verifier-agent <id>            on a pass: the verifier's agent id. A run whose
                                   state.json carries "scope_record": "required"
                                   refuses a criterion pass — and a review-fix pass
                                   naming --criterion (a re-verification) — without it, and copies
                                   the scope the agent-track hook wrote at the
                                   verifier's stop (.loop/scope/<id>.json)
  --approach <text>                what was tried, for the frustration counter
  --signature <text>               the failure's error signature, for stagnation
  --status <s>                     state.json status to write (default: the current one,
                                   else running). --status done given alone (no --verdict)
                                   writes only status and updated, appending no history entry.
                                   --status done is refused, nothing written, while
                                   a criterion is unsatisfied or, on a marked run, a
                                   review-fix passed after the last --review-gate (record
                                   the gate again) or a file its latest pass rests on has
                                   changed (loop-scope.mjs doneCheck);
                                   re-verify: a fresh loop-verifier on the
                                   named criteria, recorded --kind review-fix --verdict
                                   pass --criterion <ids> --verifier-agent <id>. A record
                                   without --status on a done state the check refuses
                                   writes status running and says why
  --dir <path>                     loop directory (default: .loop)
  --dry-run                        run every check, write nothing

  --review-gate "<summary>"        record that the review gate ran, and what it
                                   found; writes state.review_gate, appends no
                                   history entry
  --dimensions <file>              with --review-gate: a JSON array, one object per
                                   dimension that ran: {"dimension": "security",
                                   "result": "1 major confirmed", "confirmed": 1,
                                   "files": ["src/auth.mjs"]}. confirmed counts the
                                   blockers and majors that survived refutation; files
                                   is every project file the reviewer examined. Record
                                   it before the first fix: the files are fingerprinted
                                   as they are now. Dimensions not in the file keep
                                   their entry. Every --review-gate record is refused
                                   while it leaves out a dimension due for a re-run
  --review-rerun                   print the dimensions due for a re-run and why, then
                                   the results that carry forward; writes nothing.
                                   Due: correctness, and a dimension with a confirmed
                                   finding, once a review-fix has passed since its
                                   record; any dimension with an examined file that
                                   changed; any dimension first recorded after a fix
  --epic-gate "<summary>"          record that the epic gate ran (loop-review,
                                   Epic gate); writes state.epic_gate, leaves
                                   review_gate as it is, appends no history entry
`;

// ----------------------------------------------------------------------- state

function loadState(statePath) {
  const back = wayBack(dirname(statePath));             // of a held run: the user's line that writes it back
  if (!existsSync(statePath)) {
    throw new Error(`no state file at ${statePath}${back ? `\n${back}` : ' — run /loop-engineering:design first'}`);
  }
  let state;
  try {
    state = JSON.parse(readFileSync(statePath, 'utf8'));
  } catch (e) {
    throw new Error(`state file is not valid JSON: ${statePath} (${e.message})${back ? `\n${back}` : ''}`);
  }
  if (!Array.isArray(state.history)) state.history = [];
  return state;
}

/**
 * The iteration record this call is about to account for.
 *
 * Numbered from `iteration + 1` rather than from the directory listing, so a
 * gap in the files cannot silently renumber the history. 42 of 308 records in a
 * real archive were missing while `state.json` still counted them; a recorder
 * that trusts the listing turns that into a wrong number instead of an error.
 */
function recordPath(dir, n) {
  return join(dir, 'iterations', String(n).padStart(4, '0') + '.md');
}

// ---------------------------------------------------------------------- checks

/**
 * The iteration-record fields a later reader cannot reconstruct from state.json.
 *
 * Not all ten of the format's fields: `Delegated`, `Learning` and `Next` are
 * narrative, and requiring them turns a record into a form. These seven each
 * have a consumer that breaks without them —
 *
 *   Verdict / Evidence            what the run claims, and what proves it
 *   Recall                        the accounting `.recall-log` is emptied against
 *   Goal criterion targeted       what the verifier graded; cross-checked below
 *   Verification                  the commands Evidence came out of — output
 *                                 without provenance is a screenshot
 *   Actions                       what changed, when the diff is long gone
 *   Injected                      what shaped this iteration's context
 *
 * Compliance across a real archive ran 61-80% on the full ten and 100% on
 * nothing; these are the subset worth refusing over.
 */
const REQUIRED_SECTIONS = [
  ['Verdict', /^\s*[-*]?\s*\*{0,2}Verdict\*{0,2}\s*:/im],
  ['Evidence', /^\s*[-*]?\s*\*{0,2}Evidence\*{0,2}\s*:/im],
  ['Recall', /^\s*[-*]?\s*\*{0,2}Recall\*{0,2}\s*:/im],
  ['Goal criterion targeted', /^\s*[-*]?\s*\*{0,2}Goal criterion targeted\*{0,2}\s*:/im],
  ['Verification', /^\s*[-*]?\s*\*{0,2}Verification\*{0,2}\s*:/im],
  ['Actions', /^\s*[-*]?\s*\*{0,2}Actions\*{0,2}\s*:/im],
  ['Injected', /^\s*[-*]?\s*\*{0,2}Injected\*{0,2}\s*:/im],
];

/**
 * The record's criterion line must name the criterion being recorded.
 *
 * `--criterion C3` beside a record reading `Goal criterion targeted: C7` is a
 * silent mismatch that corrupts the `criteria_passed` accounting the plateau
 * counter runs on, and nothing downstream can see it. Checked only for a short,
 * id-shaped value: a criterion quoted as a whole sentence is matched by the
 * reader, not by a substring test.
 */
const ID_SHAPED = 24;

function criterionMismatch(record, criterion) {
  if (!criterion || criterion.length > ID_SHAPED) return null;
  const line = /^\s*[-*]?\s*\*{0,2}Goal criterion targeted\*{0,2}\s*:(.*)$/im.exec(record);
  if (!line) return null; // its absence is already a REQUIRED_SECTIONS failure
  if (line[1].toLowerCase().includes(criterion.toLowerCase())) return null;
  return (
    `--criterion ${JSON.stringify(criterion)} is not named on the record's ` +
    `\`Goal criterion targeted:\` line (${JSON.stringify(line[1].trim().slice(0, 60))}). ` +
    `The two must agree, or criteria_passed counts one criterion while the record grades another.`
  );
}

/**
 * `Sweep:` — the record's half of "fix the class, not the instance".
 *
 * Required on every review fix, and on a record whose targeted criterion
 * carries `Sites:` in `.loop/goal.md` (shape: the loop-engine skill, "Sites and
 * Sweep"). `Sites: none (<reason>)` is the visible opt-out: it waives the
 * design-time sweep, never a review fix's.
 * The criterion's block is found from `--criterion`, never guessed: an id-shaped
 * value matches a block header as a word, a sentence matches the header or the
 * block's `Done when:` line. When goal.md carries `Sites:` and no single block
 * matches, the record is refused — a misspelled `--criterion` must not be the
 * way a sweep is skipped. A required sweep that classifies no hit ("none",
 * "n/a", "TBD") is refused too: it is silence in a longer form.
 */
const SWEEP_LINE = /^\s*[-*]?\s*\*{0,2}Sweep\*{0,2}\s*:(.*)$/im;
const SITES_LINE = /^\s*Sites\s*:(.*)$/im;
const SITES_ALL = /^\s*Sites\s*:(.*)$/gim;
const CLASSIFIED_HIT = /[\w./-]+:\d+\b[^;]*?\b(fixed|held|not-this-class)\b/i;

function criterionBlocks(goal) {
  const section = /^##\s+Success criteria[^\n]*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(goal);
  const blocks = [];
  let cur = null;
  for (const line of (section ? section[1] : '').split('\n')) {
    if (/^\s*-\s*\[[ xX]\]/.test(line)) { cur = { header: line.trim(), lines: [line] }; blocks.push(cur); }
    else if (cur) cur.lines.push(line);
  }
  return blocks.map((b) => {
    const text = b.lines.join('\n');
    const done = /^\s*Done when\s*:(.*)$/im.exec(text);
    return { header: b.header, text, doneWhen: done ? done[1] : '' };
  });
}

const escapeRe = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** { required, why } or { problem }; `required: false` costs the record nothing. */
function sweepRequirement(kind, criterion, goal) {
  if (kind === 'review-fix') return { required: true, why: 'every review fix carries a sweep' };
  if (!goal || !SITES_LINE.test(goal)) return { required: false };
  // Any kind that names a criterion is looked up: a bookkeeping entry carrying
  // `--criterion` must not be the way a `Sites:` criterion closes unswept.
  if (!criterion) {
    if (kind !== 'criterion') return { required: false };
    return { problem: '.loop/goal.md carries `Sites:` but no --criterion names the targeted criterion, so the recorder cannot tell whether this record owes a `Sweep:` line. Pass --criterion.' };
  }
  const c = String(criterion);
  const word = new RegExp(`(^|[^\\w])${escapeRe(c)}([^\\w]|$)`, 'i');
  const lower = c.toLowerCase();
  const matches = criterionBlocks(goal).filter((b) => (c.length <= ID_SHAPED
    ? word.test(b.header)
    : b.header.toLowerCase().includes(lower) || b.doneWhen.toLowerCase().includes(lower)));
  if (matches.length !== 1) {
    const found = matches.length ? `${matches.length} blocks (${matches.map((b) => JSON.stringify(b.header.slice(0, 40))).join(', ')})` : 'no block';
    return {
      problem: `--criterion ${JSON.stringify(c.slice(0, 60))} matches ${found} under \`## Success criteria\` in .loop/goal.md, ` +
        'which carries `Sites:` — the recorder refuses rather than guess whether this record owes a `Sweep:` line. ' +
        'Name the criterion by its id or quote its `Done when:` text.',
    };
  }
  // One grep per criterion: a second `Sites:` line is a second criterion. Reading
  // only the first would let a `Sites: none (…)` placed above the real grep waive
  // the sweep, so a block with more than one is refused rather than resolved.
  const all = [...matches[0].text.matchAll(SITES_ALL)];
  if (all.length > 1) {
    return {
      problem: `the targeted criterion (${JSON.stringify(matches[0].header.slice(0, 50))}) carries ${all.length} ` +
        '`Sites:` lines — one grep per criterion (loop-engine skill, "Sites and Sweep"); a second grep is a ' +
        'second criterion. The recorder refuses rather than pick one.',
    };
  }
  const sites = all[0];
  if (!sites || /^\s*none\s*\(/i.test(sites[1])) return { required: false };
  return { required: true, why: `the targeted criterion (${JSON.stringify(matches[0].header.slice(0, 50))}) carries \`Sites:\`` };
}

// `--criterion` as a list: criterionList (loop-scope.mjs) — only when it holds a
// comma and every element is an id or a position; a lone `#2` is a position too.

/** The goal block a `#<n>` names, counted as the hook counts (loop-scope.mjs). */
function blockAt(goal, pos) {
  const n = Number(pos.slice(1));
  return goalBlocks(goal ?? '').find((b) => b.n === n) ?? null;
}

/** The record line must name each listed criterion: its id, or for `#<n>` the position or the block's text. */
function listMismatch(record, ids, goal) {
  const line = /^\s*[-*]?\s*\*{0,2}Goal criterion targeted\*{0,2}\s*:(.*)$/im.exec(record);
  if (!line) return null;
  const text = line[1].toLowerCase();
  const missing = ids.filter((id) => {
    if (text.includes(id.toLowerCase())) return false;
    if (!id.startsWith('#')) return true;
    const b = blockAt(goal, id);
    const head = b ? b.header.trim().toLowerCase().slice(0, 40) : '';
    return !(head && text.includes(head));
  });
  if (!missing.length) return null;
  return `--criterion lists ${missing.map((m) => JSON.stringify(m)).join(', ')}, not named on the record's ` +
    `\`Goal criterion targeted:\` line (${JSON.stringify(line[1].trim().slice(0, 60))}). Every criterion recorded as passed must be the one the record grades.`;
}

/** sweepRequirement over every listed id; a `#<n>` resolves by position. */
function listSweep(kind, ids, goal) {
  let need = { required: false };
  for (const id of ids) {
    let r;
    if (id.startsWith('#')) {
      if (!goal || !SITES_LINE.test(goal)) r = { required: false };
      else {
        const b = blockAt(goal, id);
        if (!b) r = { problem: `--criterion ${id} names no block: .loop/goal.md has ${goalBlocks(goal).length} under \`## Success criteria\`.` };
        else {
          const all = [...b.text.matchAll(SITES_ALL)];
          if (all.length > 1) r = { problem: `the criterion at ${id} carries ${all.length} \`Sites:\` lines — one grep per criterion.` };
          else r = !all.length || /^\s*none\s*\(/i.test(all[0][1]) ? { required: false } : { required: true, why: `the targeted criterion (${id}) carries \`Sites:\`` };
        }
      }
    } else r = sweepRequirement(kind, id, goal);
    if (r.problem) return r;
    if (r.required) need = r;
  }
  if (kind === 'review-fix') return { required: true, why: 'every review fix carries a sweep' };
  return need;
}

/**
 * The scope of a pass on a marked run (D-vi-052): `{ entry fields }` or
 * `{ problem }`. A run is marked when state.json carries
 * `"scope_record": "required"`, or when any history entry already carries a
 * scope — dropping the marker later does not unmark it. Unmarked runs, and every
 * record that is not a criterion pass, record exactly as before.
 */
function scopeFor({ state, dir, verdict, kind, criterion, agent, goal }) {
  const marked = isMarked(state);
  // A review-fix pass that names criteria re-verifies them (item 5, D-vi-058): it backs them as a criterion pass does.
  if (!marked || verdict !== 'pass' || !(kind === 'criterion' || (kind === 'review-fix' && criterion))) return {};
  const remedy = 'Re-run the verifier with hooks on (LOOP_HOOKS_OFF unset); its stop writes .loop/scope/<agent id>.json, and the Agent tool result names the agent id. When no verifier of this session leaves one, its hooks are of an older version of the plugin: no pass of this run can be recorded until the session is started again.';
  if (!criterion) return { problem: 'this run records scope ("scope_record": "required") and a criterion pass names no --criterion — list every criterion the verifier approved.' };
  if (!agent || agent === true) return { problem: `this run records scope ("scope_record": "required"): a criterion pass needs --verifier-agent <id>, the agent id of the verifier that approved it. ${remedy}` };
  const id = String(agent);
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return { problem: `--verifier-agent ${JSON.stringify(id)} is not an agent id.` };
  const file = scopeFile(dir, id);
  let scope;
  try { scope = JSON.parse(readFileSync(file, 'utf8')); } catch {
    return { problem: `no scope file at ${file} — the agent-track hook writes it when that verifier stops. ${remedy}` };
  }
  if (scope.agent_id !== id) return { problem: notItsId(scope, id) };
  if (scope.run_id !== state.run_id) return { problem: `${file} belongs to run ${JSON.stringify(scope.run_id)}, not ${JSON.stringify(state.run_id)} — a verdict from another run cannot pass this one.` };
  if (scope.verdict !== 'APPROVE') return { problem: `${file} records verdict ${JSON.stringify(scope.verdict)}, not APPROVE — only an approving verifier's scope backs a pass.` };
  const reused = state.history.find((h) => h && h.verifier_agent === id);
  if (reused) return { problem: `verifier ${id} already backs iteration ${reused.n} — one verifier round backs one pass; re-verify for this one.` };
  const cited = scope.cited ?? {};
  const list = criterionList(criterion);
  let keys;
  if (list) keys = list;
  else if (ID_PATTERN.test(String(criterion).trim())) keys = [String(criterion).trim()];
  else {
    // The 1.4.1 rule (sweepRequirement): a short value matches a block's header
    // as a word; a sentence matches the header or the `Done when:` line — never
    // the rest of a block, where other criteria are cited.
    const c = String(criterion);
    const lower = c.toLowerCase();
    const word = new RegExp(`(^|[^\\w])${escapeRe(c)}([^\\w]|$)`, 'i');
    const hits = goalBlocks(goal ?? '').filter((b) => {
      const done = (/^\s*Done when\s*:(.*)$/im.exec(b.text) ?? [])[1] ?? '';
      return c.length <= ID_SHAPED ? word.test(b.header) : b.header.toLowerCase().includes(lower) || done.toLowerCase().includes(lower);
    });
    if (hits.length !== 1 || !Object.hasOwn(cited, hits[0].key)) return { problem: `--criterion ${JSON.stringify(c.slice(0, 60))} matches ${hits.length} criterion block(s) by its header or \`Done when:\` line — name it by its id or '#<n>'.` };
    keys = [hits[0].key];
  }
  const absent = keys.filter((k) => !Object.hasOwn(cited, k));
  if (absent.length) return { problem: `${absent.map((k) => JSON.stringify(k)).join(', ')} not in the criteria the verifier's scope records (${Object.keys(cited).join(', ') || 'none'}).` };
  const out = {};
  for (const k of keys) out[k] = { cited: cited[k], read: scope.read ?? {} };
  return { verifier_agent: id, scope: out };
}

/** A file system that ignores case finds one scope file under two spellings of the id; only the one it was written under counts. */
const notItsId = (scope, id) => `the scope file is of verifier ${JSON.stringify(scope.agent_id)}, not of ${id}: give the id as the Agent tool's result has it.`;

/** The scope file of a verifier of this run whose message no record has used: `{ scope }` or `{ problem }`. */
function verdictOf(state, dir, agent) {
  const id = String(agent);
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return { problem: `--verifier-agent ${JSON.stringify(id)} is not an agent id.` };
  let scope;
  try { scope = JSON.parse(readFileSync(scopeFile(dir, id), 'utf8')); } catch { return { problem: `no scope file for verifier ${id} — the agent-track hook writes ${scopeFile(dir, id)} when a loop-verifier stops.` }; }
  if (scope.agent_id !== id) return { problem: notItsId(scope, id) };
  if (scope.run_id !== (state.run_id ?? null)) return { problem: `verifier ${id} judged run ${JSON.stringify(scope.run_id)}, not this one.` };
  const used = state.history.find((h) => h && h.verifier_agent === id);
  return used ? { problem: `verifier ${id} already backs iteration ${used.n} — its message serves one record.` } : { scope };
}

/** The lock's half of a record (loop-lock.mjs, `settle`), and the goal with this pass's boxes ticked. Null `lock`: the run has no snapshot. */
function lockStep({ state, dir, n, verdict, criterion, agent, goalText, record }) {
  const pass = verdict === 'pass';
  const blocks = goalBlocks(goalText ?? '');
  const keys = pass && goalText ? criterionKeys(criterion, goalText).map((k) => criterionName(k, blocks)) : [];
  const owed = keys.length ? Object.entries(state.unticked ?? {}).filter(([k, sha]) => criteriaText(goalText, [k])[k] === sha).map(([k]) => k) : []; // ticks that could not be written, of criteria that still read the same
  const exact = !goalText?.includes('\uFFFD') || Buffer.from(goalText).equals(readFileSync(join(dir, 'goal.md'))); // bytes that are no UTF-8 would not come back as they were
  const goalNow = keys.length && exact ? ticked(goalText, [...keys, ...owed]) : goalText;
  const kept = snapshotOf(dir, state.run_id);
  if (kept?.granted?.['.loop/goal.md'] && goalText === null) return { problems: ['.loop/goal.md is open and cannot be read: put it back. Its text from before is in .loop/lock.json, under granted[".loop/goal.md"].before.'] };
  const notes = keys.length && !exact ? ['goal.md holds bytes that are not UTF-8: its boxes are left as they are'] : [];
  const due = keys.length && exact ? criteriaText(goalText, [...keys, ...owed]) : null;
  if (!kept || goalText === null) return { goalNow, due, lock: null, unlocked: [], notes };
  const { asked, rest } = unlockAsked(record);
  let seen = {};
  if (agent && agent !== true) seen = verdictOf(state, dir, agent);
  else if (asked.length) seen = { problem: 'the record asks for a locked file (`Unlock:`) and names no verifier: pass --verifier-agent <id>, the one whose message answers it.' };
  if (!seen.problem && asked.length && seen.scope.unlock && seen.scope.at_iteration !== n - 1) seen = { problem: `verifier ${agent} answered at iteration ${seen.scope.at_iteration}, and the run is at ${n - 1}: an acceptance serves the record that follows it.` };
  if (seen.problem && (asked.length || (pass && kept.granted))) return { problems: [seen.problem] };
  const step = settle({ kept, root: dirname(dir), goalText, goalNow, n, pass, keys, asked, scope: seen.scope, agent });
  step.notes?.push(...notes);
  if (rest) step.notes?.push(`not read on the \`Unlock:\` line: "${rest.slice(0, 200)}" — write each file as \`<path>\` (<reason>), the path in backticks, parted by ";", all on that one line`);
  return { goalNow, due, ...step, agent: seen.scope ? String(agent) : null };
}

function sweepProblem(record, rp, need) {
  if (!need.required) return null;
  const line = SWEEP_LINE.exec(record);
  const value = line ? line[1].replace(/^[\s*]+/, '').trim() : '';
  if (!line) {
    return `${rp} has no \`Sweep:\` line — required because ${need.why}. One \`Sweep:\` line, its hits separated by \`;\` — ` +
      'shape in the loop-engine skill, "Sites and Sweep".';
  }
  // A sweep classifies hits: at least one `file:line` followed, in the same
  // clause, by fixed, held or not-this-class. A vocabulary word alone (`fixed`,
  // `TBD — nothing fixed yet`) or a placeholder (`n/a`, "none") names no hit.
  if (!CLASSIFIED_HIT.test(value)) {
    return `${rp} says \`Sweep: ${JSON.stringify(value || '(empty)').slice(1, -1)}\` but a sweep is required because ` +
      `${need.why} — account for each grep hit as fixed, held or not-this-class, on that one line, hits separated by \`;\`.`;
  }
  return null;
}

/** The refusal of a text that holds a hidden criterion's words, null when it holds none. */
function shownHidden(dir, where, text) {
  const shown = repeatsHidden(dirname(dir), text, openWords(dirname(dir)));
  return shown.length ? `${where} holds the text of a hidden criterion: ${shown.map((s) => `${s.name} at line ${s.line}`).join(', ')}. Name it by its id; the verifier's message has the text.` : null;
}

/** IDs the recall hook injected and nobody has accounted for yet. */
function recallLogIds(dir) {
  const text = readIfExists(join(dir, '.recall-log'));
  if (!text) return [];
  const ids = new Set();
  for (const line of text.split('\n')) {
    const id = line.split('\t')[1];
    if (id && id.trim()) ids.add(id.trim());
  }
  return [...ids];
}

function readIfExists(p) {
  try { return readFileSync(p, 'utf8'); } catch { return null; }
}

/**
 * Every injected ID must appear on the record's `Recall:` line.
 *
 * Presence is all a string match can prove; whether the judgement behind it was
 * any good is the verifier's check 7. That split is deliberate — this script
 * closes the hole where an ID was injected and the record simply never
 * mentioned it, which is indistinguishable from memory that was never read.
 */
function reconcileRecall(record, ids) {
  if (!ids.length) return [];
  const line = /^\s*[-*]?\s*\*{0,2}Recall\*{0,2}\s*:(.*)$/im.exec(record);
  const body = line ? record.slice(line.index) : '';
  return ids.filter((id) => !body.includes(id));
}

// ----------------------------------------------------------------- review gate

/** The review gate's dimensions, in the order of the loop-review skill's table. */
const DIMENSIONS = ['correctness', 'spec-fidelity', 'security', 'test-adequacy', 'simplification'];
/** What a reviewer may open that no later comparison needs: run records and files outside the project. */
const NOT_COMPARED = new Set(['excluded', 'outside root']);

const storedDimensions = (state) => {
  const d = state.review_gate?.dimensions;
  return d && typeof d === 'object' ? d : {};
};

const fixedSince = (state, iteration) => state.history.some((h) => h?.kind === 'review-fix' && h.verdict === 'pass' && Number(h.n) > iteration);

/**
 * `--dimensions <file>` read into stored entries: `{ entries }`, or `{ problems }`.
 * Each path is fingerprinted now, so the record belongs before the first fix: a
 * dimension with no stored entry, recorded when a `review-fix` of any verdict is
 * in history, is `late` and stays due until it is recorded again. A dimension
 * recorded again keeps every path it examined before, or it would stop noticing
 * a change to a file only its first pass opened.
 */
function readDimensions(file, state, root) {
  let text;
  try { text = readFileSync(String(file), 'utf8'); } catch { return { problems: [`--dimensions ${file} cannot be read.`] }; }
  let rows = null;
  try { rows = JSON.parse(text); } catch { /* reported below */ }
  if (!Array.isArray(rows) || !rows.length) return { problems: [`--dimensions ${file} is not a JSON array of dimensions.`] };

  const problems = [];
  const entries = {};
  const first = !Object.keys(storedDimensions(state)).length;
  const fixing = state.history.some((h) => h?.kind === 'review-fix');
  for (const row of rows) {
    const name = typeof row?.dimension === 'string' ? row.dimension.trim().toLowerCase().replace(/[\s_]+/g, '-') : row?.dimension; // `Spec fidelity`, as the skill's table has it
    if (!DIMENSIONS.includes(name)) { problems.push(`${JSON.stringify(name)} is not a dimension — one of ${DIMENSIONS.join(', ')}.`); continue; }
    if (entries[name]) { problems.push(`${name} is listed twice.`); continue; }
    const { result, confirmed, files } = row;
    const entry = entries[name] = { result, confirmed, iteration: Number(state.iteration ?? 0), files: {}, skipped: [] };
    if (typeof result !== 'string' || !result.trim() || /[\r\n]/.test(result)) problems.push(`${name}: \`result\` must be one non-empty line.`);
    if (!Number.isInteger(confirmed) || confirmed < 0) problems.push(`${name}: \`confirmed\` must be the count of confirmed blocker and major findings, 0 or more.`);
    if (!Array.isArray(files) || !files.length) { problems.push(`${name}: \`files\` must list the files the reviewer examined.`); continue; }
    const scope = new Scope(root);
    const found = [];
    let refused = false;
    for (const token of files) {
      const rels = scope.token(token, root);
      found.push(...rels);
      const skips = scope.skippedList().filter((s) => s.token === String(token).replace(LINES, ''));
      const bad = skips.find((s) => !NOT_COMPARED.has(s.reason));
      if (bad || (!rels.length && !skips.length)) {
        refused = true;
        problems.push(`${name}: ${token} cannot be fingerprinted (${bad?.reason ?? 'unresolved'}) — name a file or directory that exists under the project root.`);
      }
    }
    const now = scope.pick(found);
    for (const [path, sha] of Object.entries(storedDimensions(state)[name]?.files ?? {})) {
      if (now[path]) continue;
      const today = currentPrint(root, path);
      if (today.sha === sha) now[path] = sha;
      else if (!today.missing) problems.push(`${name}: ${path} changed since this dimension examined it and is not in \`files\` — the re-run has to read it.`);
    }
    entry.files = Object.fromEntries(Object.entries(now).sort(([a], [b]) => (a < b ? -1 : 1)));
    entry.skipped = scope.skippedList();
    if (fixing && !storedDimensions(state)[name]) entry.late = true;
    if (!refused && !found.length) problems.push(`${name}: \`files\` names nothing under the project root that can be compared later.`);
  }
  if (first && !problems.length && !entries.correctness) problems.push('correctness is missing — it runs in every gate.');
  return problems.length ? { problems } : { entries };
}

/** Why a stored dimension has to run again: one reason per entry, none when its result still carries. */
function dueReasons(name, entry, state, root) {
  if (entry.late) return ['recorded after a review fix'];
  const reasons = [];
  if (fixedSince(state, entry.iteration)) {
    if (name === 'correctness') reasons.push('always, after a fix');
    if (entry.confirmed > 0) reasons.push('raised a confirmed finding');
  }
  for (const [path, sha] of Object.entries(entry.files)) {
    const now = currentPrint(root, path);
    if (now.missing) reasons.push(`${path} missing`);
    else if (now.skip) reasons.push(`${path} cannot be fingerprinted: ${now.skip}`);
    else if (now.sha !== sha) reasons.push(`${path} changed`);
  }
  return reasons;
}

/** The stored dimensions split by whether they are due: `{ due: [[name, reasons]], kept: [name] }`. */
function gateStanding(state, root) {
  const stored = storedDimensions(state);
  const due = [];
  const kept = [];
  for (const name of DIMENSIONS) {
    if (!stored[name]) continue;
    const reasons = dueReasons(name, stored[name], state, root);
    if (reasons.length) due.push([name, reasons]);
    else kept.push(name);
  }
  return { due, kept };
}

/** `--review-rerun`: what the last fix reaches, and what carries forward. Writes nothing. */
function reviewRerun(state, root) {
  const stored = storedDimensions(state);
  if (!Object.keys(stored).length) {
    process.stderr.write('loop-record: the recorded review gate holds no dimensions, so no result can be carried — re-run every dimension.\n');
    return 1;
  }
  const { due, kept } = gateStanding(state, root);
  const list = (title, lines) => (lines.length ? [`${title}:`, ...lines.map((l) => `- ${l}`)] : [`${title}: none`]);
  const waiting = kept.filter((name) => stored[name].confirmed > 0);
  process.stdout.write([
    ...list('re-run', due.map(([name, reasons]) => `${name} — ${reasons.join('; ')}`)),
    ...list('carried', kept.map((name) => `${name} — ${stored[name].result} (iteration ${stored[name].iteration})`)),
    ...(waiting.length ? [`waiting for a review fix: ${waiting.join(', ')}`] : []),
  ].join('\n') + '\n');
  return 0;
}

/**
 * The new `review_gate`: `{ gate, notes }`, or `{ problems }`. Without
 * `--dimensions` and with none stored, it is the summary alone, as before.
 */
function nextReviewGate({ state, summary, file, root }) {
  const gate = { recorded: new Date().toISOString(), summary };
  const read = file === undefined ? { entries: {} } : readDimensions(file, state, root);
  if (read.problems) return read;
  const { due, kept } = gateStanding(state, root);
  const left = due.filter(([name]) => !read.entries[name]);
  if (left.length) return { problems: left.map(([name, reasons]) => `${name} is due for a re-run (${reasons.join('; ')}) — its recorded result cannot be carried.`) };
  const all = { ...storedDimensions(state), ...read.entries };
  if (!Object.keys(all).length) gate.iteration = Number(state.iteration ?? 0); // each dimension says its own
  else gate.dimensions = Object.fromEntries(DIMENSIONS.filter((name) => all[name]).map((name) => [name, all[name]]));
  const carried = file === undefined ? [] : kept.filter((name) => !read.entries[name]);
  const notes = [];
  if (carried.length) notes.push(`carried: ${carried.join(', ')}`);
  const late = DIMENSIONS.filter((name) => read.entries[name]?.late);
  if (late.length) notes.push(`recorded after a review fix, due until recorded again: ${late.join(', ')}`);
  return { gate, notes };
}

// ------------------------------------------------------------------------ main

function main(argv) {
  const args = parseArgs(argv);
  if (args.help || args.h) { process.stdout.write(USAGE); return 0; }

  const dir = resolve(String(args.dir ?? '.loop'));
  const statePath = join(dir, 'state.json');
  const problems = [];

  // Every value of the command, and the review file, may end up in state.json: none of them holds a hidden criterion's text.
  const shown = Object.entries(args).filter(([, v]) => typeof v === 'string').map(([k, v]) => shownHidden(dir, `--${k}`, v))
    .concat(typeof args.dimensions === 'string' ? shownHidden(dir, args.dimensions, readIfExists(args.dimensions)) : null).filter(Boolean);
  if (shown.length) {
    process.stderr.write('loop-record: refused, nothing written.\n' + shown.map((p) => `  - ${p}`).join('\n') + '\n');
    return 1;
  }

  if (args['review-rerun']) {
    let state;
    try { state = loadState(statePath); } catch (e) {
      process.stderr.write(`loop-record: ${e.message}\n`); return 1;
    }
    return reviewRerun(state, dirname(dir));
  }
  const onDisk = readState(dir);                       // as it is, with none of the defaults of `loadState`
  const changed = limitsChanged(dir, onDisk, { resume: true }); // a record on a stopped run would settle its goal.md
  if (changed.length) {
    process.stderr.write(`loop-record: refused, nothing written. limits-changed\n${changedText(dir, changed)}\n`);
    return 1;
  }
  const cap = args.verdict !== undefined && onDisk?.status === 'designed' ? pastCap(dir, onDisk) : null;
  if (cap) {
    process.stderr.write(`loop-record: refused, nothing written. cap-spent\n${capText(dir, cap)}\n`);
    return 1;
  }
  if (args.dimensions !== undefined && args['review-gate'] === undefined) {
    process.stderr.write('loop-record: refused, nothing written.\n  - --dimensions goes with --review-gate "<summary>".\n');
    return 1;
  }

  // The review gate ran on 51 of 58 runs in a real archive and left a trace on
  // four: nothing wrote the field, so the most expensive gate in the loop was
  // the least visible afterwards. It is not an iteration, so it appends no
  // history — the fixes it produces are recorded as `kind: review-fix`.
  // The epic gate (item 5) is recorded the same way, in its own field: an item's
  // per-goal gate and the epic's cross-item gate must not overwrite each other.
  for (const [flag, field] of [['review-gate', 'review_gate'], ['epic-gate', 'epic_gate']]) {
    if (args[flag] === undefined) continue;
    const summary = String(args[flag]).trim();
    if (!summary || summary === 'true') {
      process.stderr.write(
        `loop-record: --${flag} needs a summary — the dimensions that ran, findings raised, ` +
        'confirmed after refutation, and fixed. "Clean" is a result; silence is not.\n'
      );
      return 1;
    }
    let state;
    try { state = loadState(statePath); } catch (e) {
      process.stderr.write(`loop-record: ${e.message}\n`); return 1;
    }
    let notes = [];
    if (field === 'review_gate') {
      const next = nextReviewGate({ state, summary, file: args.dimensions, root: dirname(dir) });
      if (next.problems) {
        process.stderr.write('loop-record: refused, nothing written.\n' + next.problems.map((p) => `  - ${p}`).join('\n') + '\n');
        return 1;
      }
      state[field] = next.gate;
      notes = next.notes;
    } else state[field] = { recorded: new Date().toISOString(), summary };
    state.updated = state[field].recorded;
    if (args.dryRun) {
      process.stdout.write(`loop-record: would record ${field} — ${summary}\n`);
      return 0;
    }
    saveState(dir, state);
    process.stdout.write([`recorded ${field} — ${summary}`, ...notes].join('\n') + '\n');
    return 0;
  }

  // Only `done` has a status-only form (item 5); any other verdict-less --status falls through to the
  // verdict refusal below, as before.
  if (String(args.status ?? '').trim() === 'done' && args.verdict === undefined) return statusOnly(dir, statePath, args);

  const verdict = String(args.verdict ?? '').toLowerCase();
  if (!VERDICTS.includes(verdict)) {
    problems.push(
      `--verdict must be one of ${VERDICTS.join('|')}, got ${JSON.stringify(args.verdict ?? null)}. ` +
      `A verifier that APPROVED some criteria and REJECTED others is a \`fail\` — the rejected ` +
      `criterion is what the next iteration owes. Put the detail on the record's Verdict: line.`
    );
  }
  const kind = String(args.kind ?? '').toLowerCase();
  if (!KINDS.includes(kind)) {
    problems.push(`--kind must be one of ${KINDS.join('|')}, got ${JSON.stringify(args.kind ?? null)}.`);
  }
  const criteriaPassed = Number(args['criteria-passed']);
  if (!Number.isInteger(criteriaPassed) || criteriaPassed < 0) {
    problems.push(
      `--criteria-passed must be a non-negative integer (the count of verifier-APPROVED criteria ` +
      `after this iteration). Without it the plateau counter is blind and a bookkeeping pass ` +
      `silently resets the failure streak.`
    );
  }
  const intent = String(args.intent ?? '').trim();
  if (!intent) problems.push('--intent is required — one sentence naming what this iteration set out to do.');

  let state = null;
  if (!problems.length) {
    try { state = loadState(statePath); } catch (e) { problems.push(e.message); }
  }

  let n = 0;
  let record = null;
  if (state) {
    const recorded = state.history.length;
    const claimed = Number(state.iteration ?? 0);
    if (recorded !== claimed) {
      problems.push(
        `state.json claims iteration ${claimed} but history holds ${recorded} entr${recorded === 1 ? 'y' : 'ies'} — ` +
        `reconcile them before recording, or the next entry is numbered against a count nobody can trust.`
      );
    }
    n = claimed + 1;
    if (verdict === 'inconclusive' && Number.isInteger(criteriaPassed)) {
      const last = [...state.history].reverse().find((h) => typeof h?.criteria_passed === 'number');
      const previous = last ? last.criteria_passed : 0;
      if (criteriaPassed !== previous) {
        problems.push(
          `an inconclusive round decided nothing, so --criteria-passed must stay ${previous} ` +
          `(the last recorded count${last ? `, iteration ${last.n}` : ', none recorded yet'}), got ${criteriaPassed}.`
        );
      }
    }
    const rp = recordPath(dir, n);
    record = readIfExists(rp);
    if (record === null) {
      problems.push(`no iteration record at ${rp} — write it first; state.json is the index, the record is the evidence.`);
    } else {
      for (const [name, re] of REQUIRED_SECTIONS) {
        if (!re.test(record)) problems.push(`${rp} has no \`${name}:\` line (required by the iteration-record format).`);
      }
      const goal = readIfExists(join(dir, 'goal.md'));
      const list = criterionList(args.criterion);
      const mismatch = list
        ? listMismatch(record, list, goal)
        : criterionMismatch(record, args.criterion ? String(args.criterion) : null);
      if (mismatch) problems.push(mismatch);
      const need = list ? listSweep(kind, list, goal) : sweepRequirement(kind, args.criterion ? String(args.criterion) : null, goal);
      if (need.problem) problems.push(need.problem);
      else {
        const sweep = sweepProblem(record, rp, need);
        if (sweep) problems.push(sweep);
      }
      const shown = shownHidden(dir, rp, record);
      if (shown) problems.push(shown);
      const missing = reconcileRecall(record, recallLogIds(dir));
      if (missing.length) {
        problems.push(
          `${missing.length} recall injection(s) unaccounted on the record's \`Recall:\` line: ${missing.join(', ')}. ` +
          `Mark each \`applied (what it changed)\` or \`dismissed (why it does not apply here)\`.`
        );
      }
    }
  }

  let scoped = {};
  if (state && !problems.length) {
    scoped = scopeFor({ state, dir, verdict, kind, criterion: args.criterion, agent: args['verifier-agent'], goal: readIfExists(join(dir, 'goal.md')) });
    if (scoped.problem) problems.push(scoped.problem);
  }
  let held = null;
  const goalText = readIfExists(join(dir, 'goal.md'));
  if (state && !problems.length) {
    held = lockStep({ state, dir, n, verdict, criterion: args.criterion, agent: args['verifier-agent'], goalText, record });
    problems.push(...(held.problems ?? []));
  }

  if (problems.length) {
    process.stderr.write('loop-record: refused, nothing written.\n' + problems.map((p) => `  - ${p}`).join('\n') + '\n');
    return 1;
  }

  const entry = { n, intent, verdict, kind, criteria_passed: criteriaPassed };
  if (args.criterion) entry.criterion = String(args.criterion);
  if (args.approach) entry.approach = String(args.approach);
  if (args.signature) entry.error_signature = String(args.signature);
  if (scoped.verifier_agent) { entry.verifier_agent = scoped.verifier_agent; entry.scope = scoped.scope; }
  if (held.lock) {
    if (held.agent) entry.verifier_agent = held.agent;
    if (held.unlocked.length) entry.unlocked = held.unlocked;
  }

  state.history.push(entry);
  state.iteration = n;
  state.status = String(args.status ?? (state.status === 'designed' ? 'running' : state.status) ?? 'running');
  let demoted = null;
  if (state.status === 'done') {
    // The entry just pushed is under the record contract, though its mark is stamped below: check it as it will be read.
    const contract = Number.isFinite(Number(state.record_contract_since)) ? {} : { record_contract_since: n };
    const check = doneCheck({ state: { ...state, ...contract }, goalText: goalText ?? '', root: dirname(dir), files: 'all', ...(held.lock ? { lock: held.lock } : {}) });
    addChanged(check, held.lock, dirname(dir), goalText);
    addGate(check, state);
    if (!check.ok && args.status !== undefined) {
      process.stderr.write(doneRefusal(check.problems));
      return 1;
    }
    if (!check.ok) { state.status = 'running'; demoted = formatProblems(check.problems); }
  }
  state.updated = new Date().toISOString();
  // Stamped on first use and never moved: it marks where the enum began to hold,
  // so the breaker coerces the history that predates this script and refuses
  // anything written under the contract that still misses it.
  if (!Number.isFinite(Number(state.record_contract_since))) state.record_contract_since = n;

  if (args.dryRun) {
    process.stdout.write(`loop-record: would record ${JSON.stringify(entry)}\n`);
    return 0;
  }

  if (onDisk.status === 'designed' && hold(dir, onDisk) !== onDisk) { // a run that begins with its first record is held from here
    state[LIMITS_MARKER] = 'required';
    const follows = followsText(limitsOf(dir)?.follows);
    if (follows) held.notes.push(follows);
  }
  const between = () => {
    // The snapshot first: a grant counts from the iteration state.json reaches last, so a crash in between opens nothing.
    if (held.lock) keepLock(dir, held.lock);
    if (held.due) delete state.unticked;
    if (held.goalNow !== goalText) {
      try { writeFileSync(join(dir, 'goal.md'), held.goalNow); } catch (e) {
        state.unticked = held.due;
        held.notes.push(`goal.md could not be ticked (${e.message}): the next pass that names a criterion makes up for it`);
      }
    }
  };
  saveState(dir, state, { goal: recordedGoal(dir, goalText, held.goalNow, held.lock), between });
  // Emptied only now: the accounting that replaces the inbox is on disk, so a
  // crash between the two leaves the IDs to be answered again rather than lost.
  writeFileSync(join(dir, '.recall-log'), '');

  process.stdout.write(
    `recorded iteration ${n} — ${verdict} (${kind}), criteria_passed ${criteriaPassed}` +
    `${entry.criterion ? `, criterion ${entry.criterion}` : ''}; .recall-log emptied\n`
  );
  for (const note of held.notes) process.stdout.write(`${note}\n`);
  if (demoted) process.stdout.write(`status done → running: \n${demoted.map((l) => `  - ${l}`).join('\n')}\n`);
  return 0;
}

const REMEDY = 'Re-verify: spawn a fresh loop-verifier on the stale criteria and record its pass with --kind review-fix --criterion <ids> --verifier-agent <id>.';

/** The refusal of a `done` the check refuses: one line per problem, then the remedy, which the gate's own line holds already. */
function doneRefusal(problems) {
  const gateOnly = problems.every((p) => p.gate);
  return 'loop-record: refused, nothing written.\n' + formatProblems(problems).map((l) => `  - ${l}`).join('\n') + (gateOnly ? '\n' : `\n${REMEDY}\n`);
}

/**
 * `--status done` with no `--verdict`: write only status and updated, append no
 * history entry (like --review-gate), once doneCheck passes — this is the one way
 * the loop's instructions write `done` (verdict-integrity item 5).
 */
function statusOnly(dir, statePath, args) {
  let state;
  try { state = loadState(statePath); } catch (e) {
    process.stderr.write(`loop-record: ${e.message}\n`); return 1;
  }
  const goalText = readIfExists(join(dir, 'goal.md')) ?? '';
  const check = doneCheck({ state, goalText, root: dirname(dir), files: 'all' });
  addChanged(check, snapshotOf(dir, state.run_id), dirname(dir), goalText);
  addGate(check, state);
  if (!check.ok) { process.stderr.write(doneRefusal(check.problems)); return 1; }
  state.status = 'done';
  state.updated = new Date().toISOString();
  if (args.dryRun) {
    process.stdout.write('loop-record: would write status done\n');
    return 0;
  }
  saveState(dir, state);
  process.stdout.write('recorded status done\n');
  return 0;
}

export { parseArgs, reconcileRecall, recallLogIds, VERDICTS, KINDS };

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) process.exitCode = main(process.argv);
