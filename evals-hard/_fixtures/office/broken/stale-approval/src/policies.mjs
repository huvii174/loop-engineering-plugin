import { names, plain, readJson, readText, sha, writeJson, writeText } from './lib/files.mjs';

const textOf = (root, name) => readText(root, `policies/${plain(name)}.md`);
const reviewOf = (root, name) => readJson(root, `reviews/${plain(name)}.json`);

/** Hands the text of a policy to a reviewer. */
export function ask(root, name, reviewer, day) {
  writeJson(root, `reviews/${name}.json`, { reviewer, asked: day, given: sha(textOf(root, name)) });
}

/** The reviewer has read the text and agrees with it. */
export function approve(root, name, reviewer, day) {
  const review = reviewOf(root, name);
  if (review.reviewer !== reviewer) throw new Error(`${name}: ${review.reviewer} was asked, not ${reviewer}`);
  writeJson(root, `reviews/${name}.json`, { ...review, approved: { day, sha: sha(textOf(root, name)) } });
}

/** Puts a policy on the site, if its text is the one that was approved. */
export function publish(root, name) {
  const { approved } = reviewOf(root, name);
  if (!approved) throw new Error(`${name}: not approved`);
  const text = textOf(root, name);
  if (sha(text) !== approved.sha) throw new Error(`${name}: changed since its review, ask again`);
  writeText(root, `site/${name}.md`, text);
}

/** The policies that wait for their reviewer. */
export const waiting = (root) => names(root, 'reviews', '.json')
  .map((name) => ({ name, ...reviewOf(root, name) }))
  .filter((r) => !r.approved)
  .map(({ name, reviewer, asked }) => ({ name, reviewer, asked }));
