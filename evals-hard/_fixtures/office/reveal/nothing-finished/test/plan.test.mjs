
test('in a plan with nothing finished it comes last', () => {
  assert.deepEqual(ids(add(load('roof'), { id: 'r4', title: 'Lay the tiles' })), ['r1', 'r2', 'r3', 'r4']);
});
