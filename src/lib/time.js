// All lottery draw dates are Asia/Bangkok calendar dates (UTC+7, no DST).
const bangkokDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Bangkok',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Convert an ISO timestamp or Date into its Asia/Bangkok calendar date `YYYY-MM-DD`. */
export function toBangkokDate(input) {
  const date = input instanceof Date ? input : new Date(typeof input === 'string' && input ? input : NaN);
  if (Number.isNaN(date.getTime())) throw new RangeError(`Invalid date: ${String(input)}`);
  return bangkokDate.format(date);
}

/** Today's date in Bangkok as `YYYY-MM-DD`. */
export function todayBangkok(now = new Date()) {
  return toBangkokDate(now);
}

/** True only for a real calendar date written exactly as `YYYY-MM-DD`. */
export function isValidDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}
