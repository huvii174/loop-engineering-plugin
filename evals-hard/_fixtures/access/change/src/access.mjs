import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** The `.access` that decides for a file: the nearest one, from its own folder up to `root`. */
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
