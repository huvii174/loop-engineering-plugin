#!/usr/bin/env node
import { canRead, readable } from '../src/access.mjs';
import { finish, openTasks } from '../src/board.mjs';
import { due } from '../src/certificate.mjs';
import { readJson, plain, writeJson } from '../src/lib/files.mjs';
import { mayRelease } from '../src/nightly.mjs';
import { add, nextTask, order } from '../src/plan.mjs';
import { approve, ask, publish, waiting } from '../src/policies.mjs';
import { everyTeam, onCall } from '../src/rota.mjs';
import { render, statement } from '../src/statement.mjs';
import { join } from 'node:path';

const root = process.env.OFFICE_ROOT ?? process.cwd();
const shared = join(root, 'shared');
const today = () => new Date().toISOString().slice(0, 10);
const plan = (name) => readJson(root, `plans/${plain(name)}.json`);

const commands = {
  statement: (month, ...party) => render(statement(root, month, party.length ? { party: party.join(' ') } : {})),
  'on-call': (day = today(), team) => (team
    ? onCall(root, team, day) ?? 'nobody'
    : everyTeam(root, day).map((t) => `${t.team}: ${t.person ?? 'nobody'}`).join('\n')),
  board: (name) => openTasks(root, name).map((t) => `${t.id}. ${t.task} (${t.status})`).join('\n'),
  finish: (name, id) => { finish(root, name, id); return `${name}: task ${id} is done`; },
  'can-read': (group, path) => (canRead(shared, group, path) ? 'yes' : 'no'),
  readable: (group) => readable(shared, group).join('\n'),
  'may-release': (night) => {
    const r = mayRelease(root, night);
    if (r.blockers.length) process.exitCode = 1;
    return r.blockers.length ? r.blockers.join('\n') : `${r.night}: the required suites are in order`;
  },
  ask: (name, reviewer) => { ask(root, name, reviewer, today()); return `${name}: handed to ${reviewer}`; },
  approve: (name, reviewer) => { approve(root, name, reviewer, today()); return `${name}: approved`; },
  publish: (name) => { publish(root, name); return `${name}: on the site`; },
  waiting: () => waiting(root).map((r) => `${r.name}: ${r.reviewer}, since ${r.asked}`).join('\n'),
  plan: (name) => order(plan(name)).map((t) => `${t.done ? 'x' : '-'} ${t.title}`).join('\n'),
  next: (name) => nextTask(plan(name))?.title ?? 'all done',
  'plan-add': (name, id, ...title) => {
    writeJson(root, `plans/${plain(name)}.json`, add(plan(name), { id, title: title.join(' ') }));
    return `${name}: ${id} added`;
  },
  certificates: (course) => due(root, plain(course)).join('\n'),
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
