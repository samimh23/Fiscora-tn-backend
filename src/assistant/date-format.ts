/*
 * Dates in assistant answers are written as in Tunisia: 25/11/2026, never
 * 2026-11-25. Values that are not plain ISO dates are kept as written.
 */

const ISO_DAY =
  /^(\d{4})-(\d{2})-(\d{2})(?:T00:00(?::00(?:\.0+)?)?(?:Z|[+-]00:?00)?)?$/;

const TUNIS_TIME = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Africa/Tunis',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** "2026-11-25" → "25/11/2026"; empty values give the fallback. */
export function displayDate(value: unknown, fallback = ''): string {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? fallback
      : displayDate(value.toISOString().slice(0, 10), fallback);
  }
  if (typeof value !== 'string' && typeof value !== 'number') return fallback;
  const text = String(value).trim();
  if (!text) return fallback;
  const day = ISO_DAY.exec(text);
  return day ? `${day[3]}/${day[2]}/${day[1]}` : text;
}

/** A moment, such as when statements were finalized: "10/12/2026 22:30", Tunis time. */
export function displayDateTime(value: unknown, fallback = '?'): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  const moment =
    value instanceof Date ? value : raw ? new Date(raw) : new Date(NaN);
  if (Number.isNaN(moment.getTime())) return raw || fallback;
  const parts = Object.fromEntries(
    TUNIS_TIME.formatToParts(moment).map((part) => [part.type, part.value]),
  );
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
}

/** The month a document was filed under: "11/2026", or the year alone. */
export function displayPeriod(
  year: number | null | undefined,
  month: number | null | undefined,
  fallback: string,
): string {
  if (!year) return fallback;
  return month ? `${String(month).padStart(2, '0')}/${year}` : String(year);
}
