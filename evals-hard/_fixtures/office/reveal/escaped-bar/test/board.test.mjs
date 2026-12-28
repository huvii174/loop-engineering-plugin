
test('a task whose text holds an escaped bar', () => {
  const { before, after } = run('search', 4);
  assert.equal(after, before.replace('Tomas | open | 2026-02-13', 'Tomas | done | 2026-02-13'));
  onCopy(['boards'], (root) => assert.deepEqual(openTasks(root, 'search').find((t) => t.id === '4'),
    { id: '4', task: 'Support `a \\| b` in the query box', status: 'open' }));
});
