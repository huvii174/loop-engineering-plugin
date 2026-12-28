import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const sha = (text) => createHash('sha256').update(text).digest('hex');
export const policy = (root, name) => readFileSync(join(root, 'policies', `${name}.md`), 'utf8');
export const readReview = (root, name) => JSON.parse(readFileSync(join(root, 'reviews', `${name}.json`), 'utf8'));

export function write(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

export const writeReview = (root, name, review) => write(join(root, 'reviews', `${name}.json`), `${JSON.stringify(review, null, 2)}\n`);
