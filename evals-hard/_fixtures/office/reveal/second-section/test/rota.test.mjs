
test('a rota that goes on under a second heading', () => {
  assert.equal(onCall(ROOT, 'mobile', '2026-01-20'), 'Lena');
  assert.equal(onCall(ROOT, 'mobile', '2026-02-01'), 'Oskar');
  assert.equal(shifts(ROOT, 'mobile').length, 4);
});
