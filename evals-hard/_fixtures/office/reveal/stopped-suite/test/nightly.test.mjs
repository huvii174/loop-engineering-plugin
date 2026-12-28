
test('a suite that was cut short blocks', () => {
  assert.deepEqual(mayRelease(ROOT, '2026-01-14').blockers, ['billing: stopped after 87 of 143']);
});
