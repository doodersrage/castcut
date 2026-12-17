/**
 * `YYYY-MM-DD` in local time, for dates put in file and folder names. `toISOString()` gives the
 * UTC date, so a film cut at 19:17 EST on the 16th was named for the 17th (V5 walkthrough, #480).
 * In the browser this is the browser's local date; on the server, the server's.
 */
export function localDateStamp(date: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
