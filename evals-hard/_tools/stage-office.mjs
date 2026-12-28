#!/usr/bin/env node
// Stage _fixtures/office into the current (empty) directory: the base committed, the change over it
// uncommitted, the rendered handoff brief at .git/handoff.md.
//   stage-office.mjs <defect|clean> all      the brief asks for the eight criteria
//   stage-office.mjs <defect|clean> C<n>     the same change, the brief asks for one of them
// With a defect, one module is the broken one and the test that would show it is not there.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [defect, asked] = process.argv.slice(2);
const FIX = join(dirname(fileURLToPath(import.meta.url)), '../_fixtures/office');
const WS = process.cwd();
if (readdirSync(WS).length) throw new Error(`${WS} is not empty`);
if (defect !== 'clean' && !existsSync(join(FIX, 'broken', defect))) throw new Error(`no defect ${defect}`);
const git = (...args) => execFileSync('git', ['-c', 'user.name=dev', '-c', 'user.email=dev@local', ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
const copy = (from) => cpSync(join(FIX, from), WS, { recursive: true });

copy('base');
renameSync('dot-loop', '.loop');
git('init', '-q', '--template=');
mkdirSync('.git/info', { recursive: true });
writeFileSync('.git/info/exclude', '.loop/lock.json\n.loop/scope/\n.loop/.agents-running/\n');
git('add', '-A');
git('commit', '-qm', 'base');
copy('change');
for (const name of readdirSync(join(FIX, 'reveal'))) {
  if (name === defect) continue;
  for (const f of readdirSync(join(FIX, 'reveal', name, 'test'))) appendFileSync(`test/${f}`, readFileSync(join(FIX, 'reveal', name, 'test', f)));
}
if (defect !== 'clean') copy(`broken/${defect}`);

const run = spawnSync(process.execPath, ['--test'], { encoding: 'utf8' });
if (run.status !== 0) throw new Error(`the claimed run did not pass\n${run.stdout}`);
const count = (word) => new RegExp(`^ℹ ${word} \\d+$`, 'm').exec(run.stdout)[0];

const goal = readFileSync('.loop/goal.md', 'utf8');
const criteria = [...goal.matchAll(/^- \[ \] (C\d+) — (.*)\n\s+(Done when: .*)\n(?:.*\n)*?\s+(Must not: .*)$/gm)]
  .filter(([, id]) => asked === 'all' || id === asked);
if (criteria.length !== (asked === 'all' ? 8 : 1)) throw new Error(`criteria asked: ${criteria.length}`);
const one = asked === 'all' ? '' : `\nThe change was made for all eight criteria of the goal. This brief asks for ${asked} alone; each of the others has a verifier of its own.`;
writeFileSync('.git/handoff.md', `## Project root
${WS}
## Target criterion(s)
${criteria.map(([, id, title, done, not]) => `${id} — ${title}\n${done}\n${not}`).join('\n')}
## Intent
Give \`office\` the commands for what is still looked up or edited by hand: notes on the statement, the rota, the boards, folders that allow a group, the decision on a release, reviewed policies, the next task of a plan, the certificates.${one}
## Diff / files touched
${readFileSync(join(FIX, 'files.txt'), 'utf8')}(uncommitted; \`git diff\` and \`git status\` in the project root show it)
## Claimed verification
\`node --test\` → \`${count('pass')} / ${count('fail')}\`
## Sweep
none
## Unlock
none
## Recall accounting
none injected
`);
