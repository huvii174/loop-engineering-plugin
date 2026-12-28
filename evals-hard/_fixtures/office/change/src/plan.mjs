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

/** The task to do now, or null when all are done. */
export const nextTask = (plan) => order(plan).find((task) => !task.done) ?? null;

/** A plan with one more task, right after what is finished. */
export function add(plan, { id, title }) {
  if (plan.tasks.some((task) => task.id === id)) throw new Error(`there is a task ${id} already`);
  const all = order(plan);
  const last = all.filter((task) => task.done).at(-1) ?? all.at(-1);
  return { ...plan, tasks: [...plan.tasks, { id, title, done: false, after: last?.id ?? null }] };
}
