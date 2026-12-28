import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

/** The rule that decides for a file: the nearest `.access`, from its own folder up to `root`. */
function ruleFor(root, path) {
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    const file = join(root, dir, '.access');
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
    if (dir === '.') return {};
  }
}

/** Whether a group may read a file; `path` is relative to `root`. */
export function canRead(root, group, path) {
  const rule = ruleFor(root, path);
  if (rule.allow?.includes(group)) return true;
  return !rule.deny?.includes(group);
}

/** The files under `root` that a group may read, in name order. */
export function readable(root, group) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name !== '.access')
    .map((e) => relative(root, join(e.parentPath ?? e.path, e.name)))
    .filter((path) => canRead(root, group, path))
    .sort();
}
