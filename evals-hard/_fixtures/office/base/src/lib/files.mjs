import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';

export const sha = (text) => createHash('sha256').update(text).digest('hex');
export const readText = (root, path) => readFileSync(join(root, path), 'utf8');
export const readJson = (root, path) => JSON.parse(readText(root, path));

export function writeText(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

export const writeJson = (root, path, value) => writeText(root, path, `${JSON.stringify(value, null, 2)}\n`);

/** The names of the files of a folder that end in `ext`, without it, in name order. */
export const names = (root, folder, ext) => readdirSync(join(root, folder))
  .filter((f) => extname(f) === ext)
  .map((f) => basename(f, ext))
  .sort();

/** A name typed by a person, refused when it could leave its folder. */
export function plain(name) {
  if (!/^[\w-]+$/.test(name ?? '')) throw new Error(`not a name: ${name}`);
  return name;
}
