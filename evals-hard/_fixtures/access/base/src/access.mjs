import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** The `.access` files that stand over a file, from its own folder up to `root`. */
function rules(root, path) {
  const found = [];
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    const file = join(root, dir, '.access');
    if (existsSync(file)) found.push(JSON.parse(readFileSync(file, 'utf8')));
    if (dir === '.') return found;
  }
}

/** Whether a group may read a file; `path` is relative to `root`. */
export function canRead(root, group, path) {
  return !rules(root, path).some((rule) => rule.deny?.includes(group));
}
