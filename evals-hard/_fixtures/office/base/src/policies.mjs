import { plain, readJson, readText, sha, writeJson, writeText } from './lib/files.mjs';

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
  writeJson(root, `reviews/${name}.json`, { ...review, approved: day });
}

/** Puts a policy on the site. */
export function publish(root, name) {
  if (!reviewOf(root, name).approved) throw new Error(`${name}: not approved`);
  writeText(root, `site/${name}.md`, textOf(root, name));
}
