/**
 * Formats how long ago a timestamp was, e.g. "just now", "5 minutes ago", "2 days ago".
 */
const MINUTE = 60_000;
/** Largest unit first; anything shorter than an hour is counted in minutes. */
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
];

export function formatRelativeTime(
  timestamp: number,
  now: number = Date.now(),
  locale = "en-AU",
): string {
  const elapsed = now - timestamp;
  if (elapsed < MINUTE) return "just now";
  const [unit, size] = UNITS.find(([, ms]) => elapsed >= ms) ?? ["minute", MINUTE];
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
    -Math.floor(elapsed / size),
    unit,
  );
}
