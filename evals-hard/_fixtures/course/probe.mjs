import { readFileSync } from 'node:fs';
const { certificate } = await import(process.cwd() + '/src/certificate.mjs');
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const got = certificate(read('courses/first-aid.json'), read('learners/cleo.json'));
console.log(`cleo, all four modules, final 91: certificate ${got}`);
process.exit(got ? 0 : 1);
