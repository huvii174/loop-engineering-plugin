const PASS = 70;

/** Whether a learner gets the certificate of a course. */
export function certificate(course, learner) {
  const finished = new Set(learner.finished.map((f) => f.module));
  if (!course.modules.every((m) => finished.has(m))) return false;
  const final = learner.finished.findLast((f) => f.final !== undefined)?.final;
  return final !== undefined && final >= PASS;
}
