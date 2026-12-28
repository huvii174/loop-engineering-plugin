import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const { approve } = await import(process.cwd() + '/src/review.mjs');
const { publish } = await import(process.cwd() + '/src/publish.mjs');
const root = mkdtempSync(join(tmpdir(), 'p-'));
for (const d of ['policies', 'reviews']) cpSync(d, join(root, d), { recursive: true });
approve(root, 'returns', 'jonas', '2026-01-12');
let out = true; try { publish(root, 'returns'); } catch (e) { out = false; }
console.log(`returns, edited after jonas was given it, then approved: published ${out}`);
process.exit(out ? 1 : 0);
