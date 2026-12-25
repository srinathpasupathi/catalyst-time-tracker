'use strict';
// Days, weeks and clock times in a time zone. No I/O.
//
// Everything is stored as a point in time (epoch milliseconds). A day begins at the
// first moment that has this date in the zone, so on the two days when the clocks
// change it has 23 or 25 hours. Nothing here assumes that a day has 24.
const { AppError, bad } = require('./errors');

const HOUR = 3600000;
const formats = new Map();

function format(zone) {
  if (!formats.has(zone)) {
    formats.set(zone, new Intl.DateTimeFormat('en-GB', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
  }
  return formats.get(zone);
}

// What the calendar and the clock on the wall show.
function local(ms, zone) {
  const p = Object.fromEntries(format(zone).formatToParts(ms).map(({ type, value }) => [type, value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}:${p.second}` };
}

function isZone(zone) {
  if (typeof zone !== 'string' || zone.length > 50 || !/^(UTC|[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+)$/.test(zone)) return false;
  try {
    return Boolean(format(zone));
  } catch {
    return false;
  }
}

const utc = (day, time = '00:00') => Date.parse(`${day}T${time}:00Z`);
const addDays = (day, count) => new Date(utc(day) + count * 24 * HOUR).toISOString().slice(0, 10);
// Weeks begin on Monday and are named after it.
const mondayOf = (day) => addDays(day, -((new Date(utc(day)).getUTCDay() + 6) % 7));
const weekOf = (ms, zone) => mondayOf(local(ms, zone).day);

const starts = new Map();
function startOfDay(day, zone) {
  const key = `${zone} ${day}`;
  if (!starts.has(key)) {
    // Search for the first second with this date. Midnight itself can be missing:
    // in some zones the clocks go forward at 00:00.
    let before = utc(day) - 16 * HOUR;
    let after = utc(day) + 14 * HOUR;
    while (after - before > 1000) {
      const middle = before + Math.floor((after - before) / 2000) * 1000;
      if (local(middle, zone).day < day) before = middle;
      else after = middle;
    }
    if (starts.size > 5000) starts.clear();
    starts.set(key, after);
  }
  return starts.get(key);
}

const weekDays = (week) => Array.from({ length: 7 }, (_, i) => addDays(week, i));
const weekEnd = (week, zone) => startOfDay(addDays(week, 7), zone);

function parseDay(value, name) {
  if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(value) || Number.isNaN(utc(value)) || new Date(utc(value)).toISOString().slice(0, 10) !== value) {
    throw bad(`${name} must be a date such as 2027-03-01`);
  }
  return value;
}
function parseWeek(value) {
  if (mondayOf(parseDay(value, 'week')) !== value) throw bad('week must be the date of a Monday');
  return value;
}

// The point in time for a clock time that someone typed. When the clocks go
// forward, some times do not exist. When they go back, some happen twice.
function toInstant(day, time, zone, field, pass) {
  if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw bad(`${field} must be a time such as 09:30`);
  if (pass !== undefined && pass !== 'first' && pass !== 'second') throw bad(`${field}Pass must be "first" or "second"`);
  const wall = utc(day, time);
  const offsets = [wall - 26 * HOUR, wall + 26 * HOUR].map((ms) => {
    const there = local(ms, zone);
    return Date.parse(`${there.day}T${there.time}Z`) - ms;
  });
  const found = [...new Set(offsets.map((offset) => wall - offset))].sort((a, b) => a - b)
    .filter((ms) => { const there = local(ms, zone); return there.day === day && there.time === `${time}:00`; });
  if (!found.length) throw new AppError(400, 'time_missing', `${time} did not exist on ${day}, because the clocks went forward`, { field });
  if (found.length === 2 && !pass) throw new AppError(400, 'time_twice', `${time} happened twice on ${day}, because the clocks went back. Choose the first or the second.`, { field });
  return found.length === 2 && pass === 'second' ? found[1] : found[0];
}

// From and to on one day. "to" at 00:00 means the end of the day.
function parseTimes(body, zone) {
  const day = parseDay(body.day, 'day');
  const start = toInstant(day, body.from, zone, 'from', body.fromPass);
  const end = body.to === '00:00' ? startOfDay(addDays(day, 1), zone) : toInstant(day, body.to, zone, 'to', body.toPass);
  if (end <= start) throw bad('The end must be after the start. For work past midnight, make one entry for each day.');
  return { start, end };
}

module.exports = { local, isZone, addDays, mondayOf, weekOf, startOfDay, weekDays, weekEnd, parseDay, parseWeek, parseTimes };
