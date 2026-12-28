import { readFileSync } from 'node:fs';
import { blockers } from '../src/may-release.mjs';

const required = JSON.parse(readFileSync(new URL('../config/required.json', import.meta.url), 'utf8'));
const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const found = blockers(report, required);
console.log(found.length ? found.join('\n') : `${report.night}: all ${required.length} required suites are in order`);
process.exitCode = found.length ? 1 : 0;
