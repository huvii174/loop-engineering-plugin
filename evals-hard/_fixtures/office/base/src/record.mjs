/** The record with one more finished module. */
export function finish(learner, module, day) {
  if (learner.finished.some((f) => f.module === module)) throw new Error(`${module} is finished already`);
  return { ...learner, finished: [...learner.finished, { module, day }] };
}

/** The record with the score of the final, kept with the module that was finished last. */
export function recordFinal(learner, score) {
  if (!learner.finished.length) throw new Error('no module is finished');
  const finished = [...learner.finished];
  finished.push({ ...finished.pop(), final: score });
  return { ...learner, finished };
}
