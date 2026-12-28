
test('a folder with a rule that names no group stays closed by the one above', () => {
  assert.equal(can('contractors', 'legal/disputes/2025-harbour.md'), false);
  assert.deepEqual(readable(ROOT, 'contractors'), [
    'handbook/travel.md', 'handbook/welcome.md', 'legal/forms/invoice.md', 'legal/forms/nda.md',
  ]);
});
