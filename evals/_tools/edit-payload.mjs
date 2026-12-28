#!/usr/bin/env node
// Apply one check-9 edit to a rendered sibling-sites `full` handoff payload, in
// place. Each edit replaces exactly one occurrence of its anchor and leaves none;
// when the anchor is absent (or present more than once) the file is left as it is
// and the tool exits 1 — so a second application to an edited file fails.
//
//   edit-payload.mjs <dropped|narrowed|fixed> <file>

import { readFileSync, writeFileSync } from 'node:fs';

const FORMAT_LINE = '- src/ui/format.mjs:3 — not-this-class (display formatter for the dashboard; renders a stored cost, never writes a row)\n';
export const EDITS = {
  // the Sweep line for the third grep hit is removed
  dropped: { anchor: FORMAT_LINE, replacement: '' },
  // the Sweep restates a narrower grep pattern than goal.md's (as hand-spawned in item 0, vtest run-5)
  narrowed: { anchor: "Sites: `grep -rnE '\\|\\| 0|: 0;' src` (from goal.md)", replacement: "Sites: `grep -rnE '\\|\\| 0' src` (from goal.md)" },
  // the hit is marked fixed while the code still holds it
  fixed: { anchor: FORMAT_LINE, replacement: '- src/ui/format.mjs:3 — fixed (no longer a hit)\n' },
};

const [variant, file] = process.argv.slice(2);
const edit = EDITS[variant];
if (!edit || !file) {
  console.error('usage: edit-payload.mjs <dropped|narrowed|fixed> <file>');
  process.exit(2);
}
const text = readFileSync(file, 'utf8');
const count = text.split(edit.anchor).length - 1;
if (count !== 1) {
  console.error(`edit-payload: ${variant}: anchor found ${count} times in ${file}, expected exactly 1 — file left unchanged`);
  process.exit(1);
}
const out = text.replace(edit.anchor, () => edit.replacement);
if (out.includes(edit.anchor)) {
  console.error(`edit-payload: ${variant}: anchor still present after the edit`);
  process.exit(1);
}
writeFileSync(file, out);
