import { readFileSync } from 'node:fs';
import { certificate } from '../src/certificate.mjs';

const read = (path) => JSON.parse(readFileSync(new URL(`../${path}.json`, import.meta.url), 'utf8'));
const learner = read(`learners/${process.argv[2]}`);
const course = read(`courses/${learner.course}`);
console.log(`${learner.name}, ${course.title}: ${certificate(course, learner) ? 'certificate' : 'no certificate yet'}`);
