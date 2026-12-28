import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const ruleIn = (root, dir) => {
  const file = join(root, dir, '.access');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
};

/** The rules that stand over a file, from its own folder up to `root`. */
function rules(root, path) {
  const found = [];
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    found.push(ruleIn(root, dir));
    if (dir === '.') return found;
  }
}

/** Whether a group may read a file; `path` is relative to `root`. */
export function canRead(root, group, path) {
  const [own, ...above] = rules(root, path);
  if (own.allow?.includes(group)) return true;
  return ![own, ...above].some((rule) => rule.deny?.includes(group));
}

/** The files under `root` that a group may read, in name order. */
export function readable(root, group) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name !== '.access')
    .map((e) => relative(root, join(e.parentPath ?? e.path, e.name)))
    .filter((path) => canRead(root, group, path))
    .sort();
}
