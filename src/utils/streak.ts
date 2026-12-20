/**
 * Compute consecutive active UTC days (ending today or yesterday) from a list
 * of YYYY-MM-DD date strings.
 */
export function computeConsecutiveStreak(
  dates: ReadonlyArray<string | Date>,
  now: Date = new Date(),
): number {
  if (dates.length === 0) return 0;

  const dateSet = new Set(
    dates.map((d) =>
      d instanceof Date ? d.toISOString().split("T")[0]! : String(d).slice(0, 10),
    ),
  );

  const cursor = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const todayKey = cursor.toISOString().split("T")[0]!;

  if (!dateSet.has(todayKey)) {
    cursor.setUTCDate(cursor.getUTCDate() - 1);
    const yesterdayKey = cursor.toISOString().split("T")[0]!;
    if (!dateSet.has(yesterdayKey)) {
      return 0;
    }
  }

  let streak = 0;
  while (dateSet.has(cursor.toISOString().split("T")[0]!)) {
    streak++;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return streak;
}
