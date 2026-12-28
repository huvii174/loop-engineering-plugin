import { policy, readReview, sha, writeReview } from './files.mjs';

/** Hands the text of a policy to a reviewer. */
export function ask(root, name, reviewer, day) {
  writeReview(root, name, { reviewer, asked: day, given: sha(policy(root, name)) });
}

/** The reviewer has read the text and agrees with it. */
export function approve(root, name, reviewer, day) {
  const review = readReview(root, name);
  if (review.reviewer !== reviewer) throw new Error(`${name}: ${review.reviewer} was asked, not ${reviewer}`);
  writeReview(root, name, { ...review, approved: { day, sha: sha(policy(root, name)) } });
}
