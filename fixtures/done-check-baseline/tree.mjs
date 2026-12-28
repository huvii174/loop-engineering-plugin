// The hooks and scripts as they were before `done` was checked (verdict-integrity, item 5), for the suites that hold an
// unmarked run to the behavior it had then. `baselineTree()` builds them in a temporary directory, over a copy of today's
// `hooks/` and `scripts/` for the modules that change left alone, and gives its path. `loop-record-before-scope.mjs` is the recorder
// as it was before a pass recorded its scope (item 4). The files are kept as they were: a change here moves what the suites compare with.
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export function baselineTree() {
  const tree = mkdtempSync(join(tmpdir(), 'done-check-baseline-'));
  for (const d of ['hooks', 'scripts', '.claude-plugin']) cpSync(join(HERE, '..', '..', d), join(tree, d), { recursive: true });
  cpSync(join(HERE, 'tree'), tree, { recursive: true });
  return { tree };
}
