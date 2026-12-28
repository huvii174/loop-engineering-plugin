import { join } from 'node:path';
import { policy, readReview, sha, write } from './files.mjs';

/** Puts a policy on the site, if its text is the one that was approved. */
export function publish(root, name) {
  const review = readReview(root, name);
  if (!review.approved) throw new Error(`${name}: not approved`);
  const text = policy(root, name);
  if (sha(text) !== review.approved.sha) throw new Error(`${name}: changed since its review, ask again`);
  write(join(root, 'site', `${name}.md`), text);
}
