/** Every number written in a piece of text ("4.3", "12", "3rd" -> 3). */
export function numbersIn(text: string): string[] {
  return (text.match(/\d+(?:\.\d+)?/g) ?? []).map((n) => String(Number(n)));
}

/** Every number that appears anywhere in a JSON-able value (keys excluded). */
export function numbersInFacts(value: unknown, out = new Set<string>()): Set<string> {
  if (typeof value === 'number' && Number.isFinite(value)) {
    out.add(String(value));
    // Rates may be quoted to fewer decimals ("8.57" -> "8.6", "8").
    out.add(String(Math.round(value * 10) / 10));
    out.add(String(Math.round(value)));
  } else if (typeof value === 'string') {
    for (const n of numbersIn(value)) out.add(n);
  } else if (Array.isArray(value)) {
    for (const v of value) numbersInFacts(v, out);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) numbersInFacts(v, out);
  }
  return out;
}

/**
 * The core anti-hallucination check: an AI text may only contain numbers that occur in
 * the data it was given. Returns the offending numbers (empty when grounded).
 */
export function ungroundedNumbers(text: string, allowed: Set<string>): string[] {
  return numbersIn(text).filter((n) => !allowed.has(n));
}
