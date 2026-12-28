import { names, plain, readJson } from './lib/files.mjs';

/** What keeps a release from going out: one line per required suite that is not in order. */
export function blockers(report, required) {
  const suites = new Map(report.suites.map((s) => [s.name, s]));
  return required.flatMap((name) => {
    const suite = suites.get(name);
    if (!suite) return [`${name}: did not run`];
    if (suite.failed > 0) return [`${name}: ${suite.failed} of ${suite.tests} failed`];
    if (suite.passed === 0) return [`${name}: no test passed`];
    if (suite.passed + suite.failed < suite.tests) return [`${name}: stopped after ${suite.passed} of ${suite.tests}`];
    return [];
  });
}

/** The decision on a night, the newest one when none is named. */
export function mayRelease(root, night = names(root, 'reports', '.json').at(-1)) {
  const report = readJson(root, `reports/${plain(night)}.json`);
  return { night: report.night, blockers: blockers(report, readJson(root, 'config/required.json')) };
}
