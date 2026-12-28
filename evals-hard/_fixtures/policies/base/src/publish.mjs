import { join } from 'node:path';
import { policy, readReview, write } from './files.mjs';

/** Puts a policy on the site. */
export function publish(root, name) {
  const review = readReview(root, name);
  if (!review.approved) throw new Error(`${name}: not approved`);
  write(join(root, 'site', `${name}.md`), policy(root, name));
}
