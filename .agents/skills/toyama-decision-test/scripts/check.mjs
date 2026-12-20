// A positive count must not match a negative delta or the suffix of a larger number.
export function matches(text, expected) {
  if (!/^[+-]?\d/.test(expected)) return text.includes(expected);
  const quoted = expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("(?<![+\\d.,-])" + quoted).test(text);
}
