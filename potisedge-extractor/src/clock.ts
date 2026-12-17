/**
 * The local time of the house.
 *
 * The add-on runs in a container, and a container knows nothing about the
 * time zone the house is in unless it is told.  That matters twice over:
 *
 *  - a daily counter is only allowed to go down around midnight, and the
 *    check for that uses the local hour;
 *  - the day roll-over is noticed by watching the local date change.
 *
 * With the wrong time zone both of those land at the wrong time: a counter
 * that resets at half past midnight in the house would look to the add-on
 * like it had reset in the middle of the afternoon.
 */

export interface LocalTime {
  /** the hour of the day, 0-23 */
  hour: number;
  /** the minute of the hour, 0-59 */
  minute: number;
  /** the date, as YYYY-MM-DD */
  date: string;
}

function localDate(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

/**
 * The local time of the house.
 *
 * With no time zone given the system's own time is used, which is what
 * happens inside a container that has not been told otherwise.
 */
export function localTime(timeZone?: string, now: Date = new Date()): LocalTime {
  if (!timeZone) {
    return {
      hour: now.getHours(),
      minute: now.getMinutes(),
      date: localDate(now),
    };
  }
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const get = (type: string): string =>
      parts.find((part) => part.type === type)?.value ?? '';
    // some versions of ICU report midnight as hour 24
    const hour = Number(get('hour')) % 24;
    const minute = Number(get('minute'));
    const date = `${get('year')}-${get('month')}-${get('day')}`;
    // a container without the time zone data would hand back something that
    // is not a date - fall back on the system's own time in that case
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return {
        hour: now.getHours(),
        minute: now.getMinutes(),
        date: localDate(now),
      };
    }
    return {
      hour: Number.isFinite(hour) ? hour : now.getHours(),
      minute: Number.isFinite(minute) ? minute : now.getMinutes(),
      date,
    };
  } catch {
    // an unknown time zone name - fall back on the system's own time
    return {
      hour: now.getHours(),
      minute: now.getMinutes(),
      date: localDate(now),
    };
  }
}
