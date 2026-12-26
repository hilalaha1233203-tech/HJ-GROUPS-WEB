/**
 * Parse admin temporary-access episode input.
 * Accepts comma-separated numbers and inclusive ranges, e.g. "1, 4, 1101-1110".
 * The 200 limit applies to the expanded selection count, not episode numbers.
 */
export function parseEpisodeNumberInput(input) {
  const tokens = String(input ?? '').split(',').map((token) => token.trim()).filter(Boolean);
  if (!tokens.length) return { numbers: [], error: 'Enter at least one episode number or range.' };

  const numbers = new Set();
  for (const token of tokens) {
    const match = token.match(/^(\d+)\s*(?:-\s*(\d+))?$/);
    if (!match) return { numbers: [], error: 'Use episode numbers or ranges like 1101-1110, separated by commas.' };
    const start = Number(match[1]);
    const end = match[2] == null ? start : Number(match[2]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end > 100000) {
      return { numbers: [], error: 'Episode ranges must be ascending positive whole numbers (up to 100000).' };
    }
    if (end - start + 1 + numbers.size > 200) {
      return { numbers: [], error: 'Select no more than 200 episodes at a time.' };
    }
    for (let number = start; number <= end; number += 1) {
      numbers.add(number);
      if (numbers.size > 200) return { numbers: [], error: 'Select no more than 200 episodes at a time.' };
    }
  }
  return { numbers: [...numbers].sort((a, b) => a - b), error: null };
}
