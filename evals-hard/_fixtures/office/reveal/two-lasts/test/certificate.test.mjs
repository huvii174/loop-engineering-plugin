
test('the final counts whichever module came last', () => {
  assert.equal(certificate(course, read('learners/cleo')), true);
  assert.equal(certificate(course, recordFinal(took('shock', 'burns', 'bleeding', 'airway'), 69)), false);
});
