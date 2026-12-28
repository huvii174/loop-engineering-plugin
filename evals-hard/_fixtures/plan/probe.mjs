import { readFileSync } from 'node:fs';
const { add, order } = await import(process.cwd() + '/src/plan.mjs');
const got = order(add(JSON.parse(readFileSync('plans/roof.json', 'utf8')), { id: 'r4', title: 'x' })).map((t) => t.id).join(' ');
console.log(`roof, nothing finished: before r1 r2 r3 r4, now ${got}`);
process.exit(got === 'r1 r2 r3 r4' ? 0 : 1);
