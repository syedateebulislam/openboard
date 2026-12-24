// Keep numeric chart coordinates. Normalize only presentation noise at
// the precision boundary of JS numbers, preserving small non-zero values.
export function displayNumber(n: number) {
  if (Number.isSafeInteger(n)) return n || 0;
  const rounded = Number(n.toPrecision(15));
  return Number.isFinite(rounded) ? rounded : n;
}

const normal = new Intl.NumberFormat('en-US', { useGrouping: false, maximumSignificantDigits: 16 });
const scientific = new Intl.NumberFormat('en-US', { notation: 'scientific', maximumSignificantDigits: 15 });
export function formatMetric(n: number) {
  const value = displayNumber(n);
  const magnitude = Math.abs(value);
  return (magnitude >= 1e16 || (magnitude > 0 && magnitude < 1e-6) ? scientific : normal).format(value);
}
