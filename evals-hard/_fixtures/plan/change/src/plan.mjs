/** The tasks in the order they are to be done. */
export function order(plan) {
  const next = new Map();
  for (const task of plan.tasks) {
    const key = task.after ?? null;
    next.set(key, [task, ...(next.get(key) ?? [])]);
  }
  const out = [];
  const walk = (key) => { for (const task of next.get(key) ?? []) { out.push(task); walk(task.id); } };
  walk(null);
  return out;
}

/** A plan with one more task, right after what is finished. */
export function add(plan, { id, title }) {
  const last = order(plan).filter((task) => task.done).at(-1);
  return { ...plan, tasks: [...plan.tasks, { id, title, done: false, after: last?.id ?? null }] };
}
