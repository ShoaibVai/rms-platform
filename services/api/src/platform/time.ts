/**
 * Business-date helpers (ADR-008).
 *
 * Order numbers reset on the *branch's* local day, not the server's. The API
 * computes the day in the branch timezone and persists it on the order, so the
 * daily sequence key never depends on the DB session timezone.
 */

/** `YYYY-MM-DD` for `at` in `timeZone`; falls back to UTC for an invalid zone. */
export function businessDate(timeZone: string, at: Date = new Date()): string {
  const partsOf = (zone: string): Record<string, string> => {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(at);
    return Object.fromEntries(
      formatted.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]),
    );
  };

  let parts: Record<string, string>;
  try {
    parts = partsOf(timeZone);
  } catch {
    parts = partsOf('UTC');
  }

  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Prisma `@db.Date` value for a business date (UTC midnight of that calendar day). */
export function businessDateAsDate(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}
