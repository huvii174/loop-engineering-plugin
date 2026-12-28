
test('two transactions of one order are two lines, both with its note', () => {
  const s = statement(ROOT, '2026-03');
  assert.equal(s.lines.length, 12);
  assert.equal(s.total, 945650);
  assert.deepEqual(s.lines.filter((l) => l.ref === 'A-1054').map((l) => [l.date, l.cents, l.note]), [
    ['2026-03-06', 135000, 'delivered in two parts'],
    ['2026-03-17', 67500, 'delivered in two parts'],
  ]);
});
