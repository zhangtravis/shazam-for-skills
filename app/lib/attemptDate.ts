/** "Today at 11:19 PM" / "Yesterday at 9:02 AM" / "Sep 15 at 9:28 AM" (year
 * only when it is not this year). Replaces `toLocaleString()`, which printed
 * "9/17/2026, 11:19:11 PM" - seconds and a full date on a rep from a minute ago. */
export function formatAttemptDate(date: Date, now: Date = new Date()): string {
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, now)) return `Today at ${time}`;
  if (sameDay(date, yesterday)) return `Yesterday at ${time}`;
  const day = date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
  return `${day} at ${time}`;
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}
