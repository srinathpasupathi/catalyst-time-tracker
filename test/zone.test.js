'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { local, isZone, mondayOf, weekOf, startOfDay, weekEnd, parseTimes, parseWeek, addDays } = require('../functions/time_api/lib/zone');
const { rounded, exact } = require('../functions/time_api/lib/export');
const { readTeam } = require('../functions/time_api/lib/team');

const LONDON = 'Europe/London';
const hours = (day, zone) => (startOfDay(addDays(day, 1), zone) - startOfDay(day, zone)) / 3600000;
const iso = (ms) => new Date(ms).toISOString();

test('a day has 23, 24 or 25 hours', () => {
  assert.equal(hours('2027-03-28', LONDON), 23);
  assert.equal(hours('2027-10-31', LONDON), 25);
  assert.equal(hours('2027-06-01', LONDON), 24);
  assert.equal(hours('2027-03-14', 'America/New_York'), 23);
  assert.equal(hours('2027-11-07', 'America/New_York'), 25);
  assert.equal(hours('2027-10-31', 'Asia/Kolkata'), 24);
  assert.equal(hours('2027-04-04', 'Australia/Lord_Howe'), 24.5);
});

test('a day begins at its first moment, also where midnight does not exist', () => {
  assert.equal(iso(startOfDay('2027-06-01', LONDON)), '2027-05-31T23:00:00.000Z');
  assert.equal(iso(startOfDay('2027-01-01', 'Pacific/Kiritimati')), '2026-12-31T10:00:00.000Z');
  assert.equal(iso(startOfDay('2027-01-01', 'Pacific/Pago_Pago')), '2027-01-01T11:00:00.000Z');
  // In Chile the clocks go forward at midnight: the day begins at 01:00.
  assert.deepEqual(local(startOfDay('2024-09-08', 'America/Santiago'), 'America/Santiago'), { day: '2024-09-08', time: '01:00:00' });
  assert.equal(hours('2024-09-08', 'America/Santiago'), 23);
});

test('the same moment can be in different weeks for two people', () => {
  const moment = Date.parse('2027-02-28T23:30:00Z'); // a Sunday in London, Monday in Kolkata
  assert.equal(weekOf(moment, LONDON), '2027-02-22');
  assert.equal(weekOf(moment, 'Asia/Kolkata'), '2027-03-01');
  assert.equal(mondayOf('2027-01-01'), '2026-12-28');
  assert.equal((weekEnd('2027-03-22', LONDON) - startOfDay('2027-03-22', LONDON)) / 3600000, 167);
  assert.equal((weekEnd('2027-10-25', LONDON) - startOfDay('2027-10-25', LONDON)) / 3600000, 169);
  assert.throws(() => parseWeek('2027-03-02'), /Monday/);
});

test('typed times on the two days when the clocks change', () => {
  const times = (day, from, to, more) => { const { start, end } = parseTimes({ day, from, to, ...more }, LONDON); return (end - start) / 3600000; };
  assert.equal(times('2027-03-28', '00:30', '03:00'), 1.5);
  assert.throws(() => times('2027-03-28', '01:30', '03:00'), { code: 'time_missing', more: { field: 'from' } });
  assert.equal(times('2027-10-31', '00:30', '03:00'), 3.5);
  assert.throws(() => times('2027-10-31', '00:30', '01:30'), { code: 'time_twice', more: { field: 'to' } });
  assert.equal(times('2027-10-31', '00:30', '01:30', { toPass: 'first' }), 1);
  assert.equal(times('2027-10-31', '00:30', '01:30', { toPass: 'second' }), 2);
  assert.equal(times('2027-10-31', '01:30', '01:15', { fromPass: 'first', toPass: 'second' }), 0.75);
  assert.equal(times('2027-10-31', '00:00', '00:00'), 25);
  assert.throws(() => times('2027-06-01', '10:00', '09:00'), /after the start/);
  for (const time of ['24:00', '9:00', '09:60', '', undefined, 9]) assert.throws(() => times('2027-06-01', time, '12:00'), /must be a time/);
  for (const day of ['2027-02-29', '2027-13-01', '1.3.2027', undefined]) assert.throws(() => times(day, '10:00', '11:00'), /must be a date/);
});

test('time zones', () => {
  for (const zone of [LONDON, 'UTC', 'Asia/Kolkata', 'America/Argentina/Buenos_Aires']) assert.equal(isZone(zone), true, zone);
  for (const zone of ['', 'Mars/Base', '+01:00', 'CET; DROP', undefined, 5]) assert.equal(isZone(zone), false, String(zone));
});

test('rounding', () => {
  const nearest = { minutes: 15, mode: 'nearest' };
  assert.deepEqual([0, 449, 450, 3600, 4049, 4050].map((s) => rounded(s, nearest)), [0, 0, 0.25, 1, 1, 1.25]);
  assert.deepEqual([0, 1, 900, 901].map((s) => rounded(s, { minutes: 15, mode: 'up' })), [0, 0.25, 0.25, 0.5]);
  assert.equal(exact(90061), '25:01:01');
});

test('team.json is checked', () => {
  const team = require('../functions/time_api/team.json');
  assert.equal(readTeam(team).name, team.name);
  const project = team.projects[0];
  for (const wrong of [{ name: '' }, { rounding: { minutes: 7, mode: 'nearest' } }, { rounding: { minutes: 15, mode: 'down' } }, { projects: [] }, { projects: [project, project] },
    { projects: [{ ...project, id: 'Web Site' }] }, { projects: [{ ...project, active: 'yes' }] }]) {
    assert.throws(() => readTeam({ ...team, ...wrong }), /team\.json/, JSON.stringify(wrong));
  }
});
