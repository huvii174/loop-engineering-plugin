import { names, readJson } from './lib/files.mjs';

const PASS = 70;

/** Whether a learner gets the certificate of a course. */
export function certificate(course, learner) {
  const finished = new Set(learner.finished.map((f) => f.module));
  if (!course.modules.every((m) => finished.has(m))) return false;
  const final = learner.finished.find((f) => f.final !== undefined)?.final;
  return final !== undefined && final >= PASS;
}

/** The names of the learners of a course who get its certificate. */
export function due(root, id) {
  const course = readJson(root, `courses/${id}.json`);
  return names(root, 'learners', '.json')
    .map((name) => readJson(root, `learners/${name}.json`))
    .filter((learner) => learner.course === id && certificate(course, learner))
    .map((learner) => learner.name);
}
