// Prices are kept as whole cents.
export function formatPrice(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}
