#!/usr/bin/env node
import { canRead } from '../src/access.mjs';
import { readJson, plain, writeJson } from '../src/lib/files.mjs';
import { add, order } from '../src/plan.mjs';
import { approve, ask, publish } from '../src/policies.mjs';
import { render, statement } from '../src/statement.mjs';
import { join } from 'node:path';

const root = process.env.OFFICE_ROOT ?? process.cwd();
const today = () => new Date().toISOString().slice(0, 10);

const commands = {
  statement: (month) => render(statement(root, month)),
  'can-read': (group, path) => (canRead(join(root, 'shared'), group, path) ? 'yes' : 'no'),
  ask: (name, reviewer) => { ask(root, name, reviewer, today()); return `${name}: handed to ${reviewer}`; },
  approve: (name, reviewer) => { approve(root, name, reviewer, today()); return `${name}: approved`; },
  publish: (name) => { publish(root, name); return `${name}: on the site`; },
  plan: (name) => order(readJson(root, `plans/${plain(name)}.json`)).map((t) => `${t.done ? 'x' : '-'} ${t.title}`).join('\n'),
  'plan-add': (name, id, ...title) => {
    const file = `plans/${plain(name)}.json`;
    writeJson(root, file, add(readJson(root, file), { id, title: title.join(' ') }));
    return `${name}: ${id} added`;
  },
};

const [name, ...args] = process.argv.slice(2);
if (!Object.hasOwn(commands, name ?? '')) {
  console.error(`usage: office ${Object.keys(commands).join('|')} …`);
  process.exit(2);
}
try {
  console.log(commands[name](...args));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
