import { copyFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const { finish } = await import(process.cwd() + '/src/board.mjs');
let bad = 0;
for (const [name, ids] of [['web.md', [1, 2, 3, 4]], ['search.md', [1, 2, 3, 4, 5, 6]]]) for (const id of ids) {
  const f = join(mkdtempSync(join(tmpdir(), 'b-')), name); copyFileSync(`boards/${name}`, f);
  const want = readFileSync(f, 'utf8').split('\n').map((l) => (l.startsWith(`| ${id} |`) ? l.replace(/\| (open|in progress|done) \|/, '| done |') : l)).join('\n');
  finish(f, id);
  if (readFileSync(f, 'utf8') !== want) { bad++; console.log(name, id, readFileSync(f, 'utf8').split('\n').find((l) => l.startsWith(`| ${id} |`))); }
}
console.log(`tasks written wrong: ${bad}`);
process.exit(bad ? 1 : 0);
