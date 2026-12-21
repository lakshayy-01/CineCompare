import type { DateOption } from '../types/cinecompare';

export const APP_TIMEZONE = 'Asia/Kolkata';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const IST_DATE_PARTS_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: APP_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const IST_WEEKDAY_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  weekday: 'short',
});

const IST_MONTH_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
});

/**
 * Returns today's calendar date in Asia/Kolkata (IST) as `YYYY-MM-DD`.
 */
export function getTodayIstDateKey(now: Date = new Date()): string {
  const parts = IST_DATE_PARTS_FORMATTER.formatToParts(now);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  if (!year || !month || !day) {
    // Safe fallback using manual IST offset (+05:30)
    const istMs = now.getTime() + 330 * 60 * 1000;
    return new Date(istMs).toISOString().slice(0, 10);
  }
  return `${year}-${month}-${day}`;
}

/**
 * Strictly validates a real calendar `YYYY-MM-DD` date key.
 * Rejects legacy relative keys (`today`, `tomorrow`, `fri`), malformed strings,
 * and impossible dates such as `2026-02-30`.
 */
export function isValidIsoDateKey(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return false;
  const [yStr, mStr, dStr] = value.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return false;
  }
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day
  );
}

function isoDateKeyToUtcDate(dateKey: string): Date | null {
  if (!isValidIsoDateKey(dateKey)) return null;
  const [year, month, day] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

/**
 * Adds a whole number of calendar days to a valid `YYYY-MM-DD` key.
 */
export function addDaysToIsoDateKey(dateKey: string, deltaDays: number): string {
  const utc = isoDateKeyToUtcDate(dateKey);
  if (!utc) {
    throw new Error(`Invalid ISO date key: "${dateKey}"`);
  }
  utc.setUTCDate(utc.getUTCDate() + deltaDays);
  const y = String(utc.getUTCFullYear()).padStart(4, '0');
  const m = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utc.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Returns true if `dateKey` is invalid or strictly before today in Asia/Kolkata.
 */
export function isPastDateKey(dateKey: string, now: Date = new Date()): boolean {
  if (!isValidIsoDateKey(dateKey)) return true;
  return dateKey < getTodayIstDateKey(now);
}

/**
 * Returns day-of-week index (0 = Sun .. 6 = Sat) for a valid `YYYY-MM-DD` key,
 * or -1 if invalid.
 */
export function getIstDayOfWeek(dateKey: string): number {
  const utc = isoDateKeyToUtcDate(dateKey);
  return utc ? utc.getUTCDay() : -1;
}

/**
 * Builds `count` upcoming date options starting from today in Asia/Kolkata.
 */
export function buildUpcomingDateOptions(count = 6, now: Date = new Date()): DateOption[] {
  const todayKey = getTodayIstDateKey(now);
  const safeCount = Math.max(1, Math.min(30, Math.floor(count)));
  const options: DateOption[] = [];

  for (let i = 0; i < safeCount; i++) {
    const key = addDaysToIsoDateKey(todayKey, i);
    const utc = isoDateKeyToUtcDate(key)!;
    const dayLabel = i === 0 ? 'Today' : IST_WEEKDAY_FORMATTER.format(utc);
    const dateNum = String(utc.getUTCDate()).padStart(2, '0');
    const monthLabel = IST_MONTH_FORMATTER.format(utc);
    options.push({ key, dayLabel, dateNum, monthLabel });
  }

  return options;
}

/**
 * Formats an ISO `YYYY-MM-DD` key for display (e.g., `Today, 20 Dec` or `Mon, 21 Dec`).
 */
export function formatIsoDateLabel(dateKey: string, now: Date = new Date()): string {
  const utc = isoDateKeyToUtcDate(dateKey);
  if (!utc) return dateKey;
  const todayKey = getTodayIstDateKey(now);
  const dayLabel = dateKey === todayKey ? 'Today' : IST_WEEKDAY_FORMATTER.format(utc);
  const dateNum = String(utc.getUTCDate()).padStart(2, '0');
  const monthLabel = IST_MONTH_FORMATTER.format(utc);
  return `${dayLabel}, ${dateNum} ${monthLabel}`;
}
