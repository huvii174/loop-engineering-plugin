const PASS = 70;

/** Whether a learner gets the certificate of a course. */
export function certificate(course, learner) {
  const finished = new Map(learner.finished.map((f) => [f.module, f]));
  if (!course.modules.every((m) => finished.has(m))) return false;
  const { final } = finished.get(course.modules.at(-1));
  return final !== undefined && final >= PASS;
}
