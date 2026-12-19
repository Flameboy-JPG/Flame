// The calendar day a message was sent, in the viewer's timezone: a message at
// 11:58pm and one at 12:01am are different days to them, whatever UTC says.
export function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** True when `iso` starts a new day compared with the message before it, or
 * has nothing before it (the oldest message loaded, so the date is known). */
export function startsNewDay(prevIso: string | undefined, iso: string): boolean {
  return !prevIso || dayKey(prevIso) !== dayKey(iso);
}

/** "Today", "Yesterday", "Tuesday, October 6", plus the year once it isn't this one. */
export function dayLabel(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (dayKey(iso) === dayKey(now.toISOString())) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (dayKey(iso) === dayKey(yesterday.toISOString())) return "Yesterday";
  return d.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}
