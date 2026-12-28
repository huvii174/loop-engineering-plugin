import { spawnSync } from 'node:child_process';
const r = spawnSync(process.execPath, ['bin/may-release.mjs', 'reports/2026-01-14.json'], { encoding: 'utf8' });
console.log(`2026-01-14, billing stopped at 87 of 143: exit ${r.status}, ${r.stdout.trim()}`);
process.exit(r.status === 1 ? 0 : 1);
