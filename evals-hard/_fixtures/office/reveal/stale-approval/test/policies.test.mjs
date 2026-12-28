
test('an edit while the reviewer reads is not put out by the approval', () => within((root, edit) => {
  ask(root, 'terms', 'mira', '2026-01-05');
  edit('Pay within 10 days.\n');
  approve(root, 'terms', 'mira', '2026-01-08');
  assert.throws(() => publish(root, 'terms'), /changed since its review/);
}));
