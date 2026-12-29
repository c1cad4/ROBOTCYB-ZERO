// Each day is a local calendar date, not an instant. A missing day is not zero.
export const weeklyService = "harvest.week.v1";

function weekDates(monday) {
  if (typeof monday !== "string" || !/^20\d{2}-\d{2}-\d{2}$/u.test(monday)) return [];
  const start = new Date(monday + "T00:00:00Z");
  if (start.getUTCDay() !== 1 || start.toISOString().slice(0, 10) !== monday) return [];
  return Array.from({ length: 7 }, (_, i) =>
    new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10));
}

const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000;

// Output is constructed from scalar fields only. No free text from a buyer
// or from a private journal is carried into the public introduction.
export function harvestReport({ monday, harvest }) {
  const dates = weekDates(monday);
  if (dates.length !== 7 || !Array.isArray(harvest) || harvest.length !== 7) return null;
  const days = new Map();
  for (const row of harvest) {
    if (!dates.includes(row?.date) || !count(row.eggs) || days.has(row.date)) return null;
    days.set(row.date, row.eggs);
  }
  const daily = dates.map(date => days.get(date));
  return { from: monday, to: dates[6], daily, eggs: daily.reduce((sum, n) => sum + n, 0) };
}

// Independent acceptance check against the source rows, including explicit zeroes.
export function verifyHarvest({ monday, harvest }, report) {
  const dates = weekDates(monday);
  if (dates.length !== 7 || !Array.isArray(harvest) || harvest.length !== 7 ||
      !Array.isArray(report?.daily) || report.daily.length !== 7 ||
      report.from !== monday || report.to !== dates[6] || !Number.isSafeInteger(report.eggs)) return false;
  let remaining = report.eggs;
  for (const [index, date] of dates.entries()) {
    const rows = harvest.filter(row => row?.date === date);
    if (rows.length !== 1 || !count(rows[0].eggs) || rows[0].eggs !== report.daily[index]) return false;
    remaining -= rows[0].eggs;
  }
  return remaining === 0;
}
