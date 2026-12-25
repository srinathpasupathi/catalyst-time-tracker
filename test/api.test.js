'use strict';
// The real handler and the real @zcatalyst packages, against a fake Catalyst API.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createFakeCatalyst, CATALYST_HEADERS } = require('../dev/fake-catalyst');
const { TABLES } = require('../dev/fixtures');
const { createHandler } = require('../functions/time_api/lib/app');
const { readTeam } = require('../functions/time_api/lib/team');
const example = require('./team.example.json');

const FUNCTION = path.join(__dirname, '../functions/time_api');
const STORE = require.resolve('../functions/time_api/lib/store');
const ADMIN = 'test-admin-key';
const WEEK = '2027-03-01'; // a Monday
const uuid = () => crypto.randomUUID();
const at = (text) => { clock = Date.parse(text); };
const logged = [];
let adminKeyHash;
let clock;
let tables;
let fake;
let server;
let base;
let keys;

before(async () => {
  tables = structuredClone(TABLES);
  fake = createFakeCatalyst({ tables });
  await fake.start();
  server = http.createServer((req, res) => {
    Object.assign(req.headers, CATALYST_HEADERS);
    // Loaded for each request: tests can throw away what it remembers.
    createHandler({ getStore: require(STORE).getStore, team: readTeam(example), adminKeyHash, now: () => clock, log: { error: (line) => logged.push(line) } })(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await fake.stop();
});
beforeEach(async () => {
  adminKeyHash = crypto.createHash('sha256').update(ADMIN).digest('hex');
  fake.intercept = async () => undefined;
  for (const name of Object.keys(fake.rows)) fake.rows[name] = [];
  at('2027-03-05T12:00:00Z'); // Friday
  keys = {};
  for (const [id, role, zone] of [['emma', 'member', 'Europe/London'], ['tom', 'member', 'Asia/Kolkata'], ['mia', 'manager', 'Europe/London'], ['max', 'manager', 'Europe/London']]) {
    keys[id] = (await ok(admin('people', { id, name: `${id} O'Neil`, role, zone }))).key;
  }
  logged.length = 0;
});

async function call(method, route, body, headers = {}) {
  const response = await fetch(base + route, {
    method, headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
    body: typeof body === 'string' ? body : body && JSON.stringify(body),
  });
  const text = Buffer.from(await response.arrayBuffer()).toString('utf8');
  return { status: response.status, headers: response.headers, body: text.startsWith('{') ? JSON.parse(text) : text };
}
async function ok(promise) {
  const answer = await promise;
  assert.ok(answer.status < 300, `${answer.status} ${JSON.stringify(answer.body)}`);
  return answer.body;
}
const admin = (route, body) => call(body ? 'POST' : 'GET', `/api/admin/${route}`, body, { 'x-admin-key': ADMIN });
const as = (id, route, body) => call(body ? 'POST' : 'GET', `/api/${route}`, body, { 'x-access-key': keys[id] });
const start = (id, more = {}) => as(id, 'timer/start', { project: 'web', key: uuid(), ...more });
const stop = (id, timer) => as(id, 'timer/stop', { timer });
const add = (id, day, from, to, more = {}) => as(id, 'entries', { project: 'web', day, from, to, key: uuid(), ...more });
const week = (id, name = WEEK) => ok(as(id, `week?week=${name}`));
async function submitted(id, name = WEEK) {
  const { revision } = await week(id, name);
  return ok(as(id, 'week/submit', { week: name, revision }));
}
async function approved(id, name = WEEK) {
  const { revision } = await submitted(id, name);
  return ok(as('mia', `people/${id}/approve`, { week: name, revision }));
}
const errors = (answers) => answers.map((a) => a.body.error || 'ok').sort();
const count = (answers, status) => answers.filter((a) => a.status === status).length;
const isRow = ({ method, path: p }) => method === 'POST' && p === '/table/TimeLedger/row';
const kinds = (id) => fake.rows.TimeLedger.filter((r) => r.person_id === id).map((r) => r.event_kind);

// Holds back every insert until `wanted` callers have read and want to write.
function writeTogether(wanted) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let waiting = 0;
  fake.intercept = async (c) => {
    if (isRow(c) && waiting < wanted) { if (++waiting === wanted) release(); await gate; }
  };
}

test('main path: timer, entry by hand, submit, approve, export', async () => {
  const { timer } = await ok(start('emma', { note: "Emma's page" }));
  assert.equal(timer.from, '12:00');
  at('2027-03-05T13:07:30.900Z');
  assert.equal((await ok(stop('emma', timer.no))).seconds, 4050);
  await ok(add('emma', '2027-03-01', '09:00', '17:00'));
  const sheet = await week('emma');
  assert.deepEqual([sheet.status, sheet.seconds, sheet.days[0].seconds, sheet.days[4].seconds], ['open', 8 * 3600 + 4050, 8 * 3600, 4050]);
  await submitted('emma');
  assert.deepEqual((await ok(as('mia', 'waiting'))).waiting, [{ week: WEEK, person: 'emma', name: "emma O'Neil", canDecide: true }]);
  const seen = await ok(as('mia', `people/emma/week?week=${WEEK}`));
  const done = await ok(as('mia', 'people/emma/approve', { week: WEEK, revision: seen.revision }));
  assert.equal(done.status, 'approved');
  assert.deepEqual((await ok(as('mia', 'waiting'))).waiting, []);
  const invoice = await ok(as('mia', 'projects/web/invoice?from=2027-03-01&to=2027-03-31'));
  assert.deepEqual(invoice.lines.map((l) => [l.day, l.person, l.seconds, l.hours]), [['2027-03-01', 'emma', 28800, 8], ['2027-03-05', 'emma', 4050, 1.25]]);
  assert.deepEqual([invoice.hours, invoice.seconds], [9.25, 32850]);
});

test('20 starts at once from many tabs give one running timer', async () => {
  for (const id of ['emma', 'tom', 'mia']) {
    writeTogether(20);
    const answers = await Promise.all(Array.from({ length: 20 }, () => start(id)));
    assert.equal(count(answers, 200), 1);
    assert.equal(answers.filter((a) => a.body.error === 'already_running').length, 19);
    assert.deepEqual(kinds(id), ['started']);
  }
});

test('the same start sent again gives the same timer', async () => {
  const key = uuid();
  writeTogether(5);
  const answers = await Promise.all(Array.from({ length: 5 }, () => start('emma', { key })));
  assert.equal(count(answers, 200), 5);
  assert.equal(new Set(answers.map((a) => a.body.timer.no)).size, 1);
  await ok(stop('emma', answers[0].body.timer.no));
  assert.equal((await start('emma', { key })).body.error, 'already_finished');
  assert.equal((await ok(as('emma', 'timer'))).timer, null);
});

test('start and stop at the same moment: never two timers, never an overlap', async () => {
  for (let round = 0; round < 8; round++) {
    const { timer } = await ok(start('emma'));
    clock += 60000;
    if (round % 2) writeTogether(3); // the three stops; a start is refused before it writes
    const answers = await Promise.all([stop('emma', timer.no), start('emma'), stop('emma', timer.no), start('emma'), stop('emma', timer.no), start('emma')]);
    fake.intercept = async () => undefined;
    assert.equal(count([answers[0], answers[2], answers[4]], 200), 3, 'every stop is answered, once saved');
    assert.ok(count([answers[1], answers[3], answers[5]], 200) <= 1);
    const now = (await ok(as('emma', 'timer'))).timer;
    clock += 60000;
    if (now) await ok(stop('emma', now.no));
  }
  // The rows must alternate: started, stopped, started, stopped.
  assert.ok(kinds('emma').every((kind, i) => kind === (i % 2 ? 'stopped' : 'started')), kinds('emma').join());
  const parts = (await week('emma')).days.flatMap((d) => d.parts);
  assert.ok(parts.every((p, i) => !i || p.from >= parts[i - 1].to));
});

test('an old tab cannot stop a newer timer, and a stop can be sent again', async () => {
  const first = (await ok(start('emma'))).timer.no;
  clock += 60000;
  const stopped = await ok(stop('emma', first));
  const second = (await ok(start('emma'))).timer.no;
  clock += 60000;
  assert.deepEqual(await ok(stop('emma', first)), stopped);
  assert.equal((await ok(as('emma', 'timer'))).timer.no, second);
  assert.equal((await as('emma', 'timer/discard', { timer: first })).body.error, 'already_finished');
  assert.equal((await stop('emma', 99)).status, 404);
  assert.equal((await stop('tom', second)).status, 404);
  await ok(as('emma', 'timer/discard', { timer: second }));
  await ok(as('emma', 'timer/discard', { timer: second }));
  assert.equal((await week('emma')).seconds, 60);
});

test('lost replies: the row is recognised and nothing is saved twice', async () => {
  let left = 1;
  fake.intercept = async (c) => (isRow(c) && left-- > 0 ? 'drop' : undefined);
  const { timer } = await ok(start('emma'));
  assert.deepEqual(kinds('emma'), ['started']);
  clock += 3600000;
  left = 1;
  await ok(stop('emma', timer.no));
  assert.deepEqual(kinds('emma'), ['started', 'stopped']);
  fake.intercept = async () => undefined;
  const key = uuid();
  const one = await ok(add('emma', '2027-03-02', '09:00', '10:00', { key }));
  assert.deepEqual(await ok(add('emma', '2027-03-02', '09:00', '10:00', { key })), one);
  assert.equal((await add('emma', '2027-03-02', '09:00', '11:00', { key })).body.error, 'key_reused');
  assert.equal((await week('emma')).seconds, 7200);
  left = 1;
  fake.intercept = async (c) => (isRow(c) && left-- > 0 ? 'drop' : undefined);
  assert.equal((await submitted('emma')).status, 'submitted');
  left = 1;
  assert.equal((await ok(as('emma', 'week/take-back', { week: WEEK }))).status, 'open');
  assert.deepEqual(kinds('emma').slice(-2), ['submitted', 'taken_back']);
});

test('entries cannot overlap, also when they arrive together', async () => {
  await ok(add('emma', '2027-03-01', '09:00', '12:00'));
  for (const [from, to] of [['09:00', '12:00'], ['08:00', '09:01'], ['11:59', '13:00'], ['10:00', '11:00'], ['08:00', '13:00']]) {
    assert.equal((await add('emma', '2027-03-01', from, to)).body.error, 'overlap', `${from} ${to}`);
  }
  await ok(add('emma', '2027-03-01', '12:00', '13:00'));
  await ok(add('emma', '2027-03-01', '08:00', '09:00'));
  writeTogether(10);
  const answers = await Promise.all(Array.from({ length: 10 }, () => add('emma', '2027-03-02', '09:00', '10:00')));
  assert.equal(count(answers, 200), 1);
  assert.equal(count(answers, 409), 9);
  await ok(add('tom', '2027-03-01', '09:00', '12:00')); // another person is free to
});

test('an entry cannot overlap the running timer or end in the future', async () => {
  await ok(start('emma')); // 12:00 in London
  at('2027-03-05T14:00:00Z');
  assert.equal((await add('emma', '2027-03-05', '11:00', '12:30')).body.error, 'overlap');
  assert.equal((await add('emma', '2027-03-05', '12:30', '13:00')).body.error, 'overlap');
  await ok(add('emma', '2027-03-05', '11:00', '12:00'));
  assert.equal((await add('tom', '2027-03-05', '19:00', '19:31')).status, 400); // it is 19:30 in Kolkata
  await ok(add('tom', '2027-03-05', '19:00', '19:30'));
});

test('change and remove', async () => {
  const { entry } = await ok(add('emma', '2027-03-01', '09:00', '12:00', { note: 'A' }));
  await ok(add('emma', '2027-03-01', '13:00', '14:00'));
  await ok(as('emma', `entries/${entry}`, { day: '2027-03-02', from: '09:00', to: '10:00', note: 'B', project: 'support' }));
  const sheet = await week('emma');
  assert.deepEqual([sheet.days[0].seconds, sheet.days[1].parts[0].note, sheet.days[1].parts[0].project, sheet.seconds], [3600, 'B', 'support', 7200]);
  assert.equal((await as('emma', `entries/${entry}`, { day: '2027-03-01', from: '13:30', to: '15:00' })).body.error, 'overlap');
  assert.equal((await as('emma', `entries/${entry}`, { day: '2027-02-28', from: '09:00', to: '10:00' })).body.error, 'other_week');
  assert.equal((await as('emma', `entries/${entry}`, {})).status, 400);
  assert.equal((await as('emma', `entries/${entry}`, { project: 'old' })).status, 400);
  assert.equal((await as('tom', `entries/${entry}`, { note: 'x' })).status, 404);
  assert.equal((await as('mia', `entries/${entry}/remove`, {})).status, 404);
  const rows = fake.rows.TimeLedger.length;
  await ok(as('emma', `entries/${entry}`, { note: 'B' }));
  assert.equal(fake.rows.TimeLedger.length, rows, 'nothing changed, so no new row');
  await ok(as('emma', `entries/${entry}/remove`, {}));
  await ok(as('emma', `entries/${entry}/remove`, {}));
  assert.equal((await as('emma', `entries/${entry}`, { note: 'C' })).status, 404);
  assert.equal((await week('emma')).seconds, 3600);
});

test('an approved week cannot be changed in any way', async () => {
  const { entry } = await ok(add('emma', '2027-03-01', '09:00', '12:00'));
  await approved('emma');
  const before = await week('emma');
  const { revision } = before;
  const tries = [add('emma', '2027-03-02', '09:00', '10:00'), as('emma', `entries/${entry}`, { note: 'x' }), as('emma', `entries/${entry}/remove`, {}), start('emma'),
    as('emma', 'week/take-back', { week: WEEK }), as('emma', 'week/submit', { week: WEEK, revision })];
  for (const answer of await Promise.all(tries)) assert.deepEqual([answer.status, answer.body.error], [409, 'week_approved']);
  assert.equal((await as('max', 'people/emma/send-back', { week: WEEK, revision, reason: 'x' })).body.error, 'not_submitted');
  assert.deepEqual(await week('emma'), before);
  at('2027-03-08T09:00:00Z');
  await ok(start('emma')); // the next week is open
});

test('a submitted week can be taken back or sent back', async () => {
  await ok(add('emma', '2027-03-01', '09:00', '12:00'));
  await submitted('emma');
  assert.equal((await add('emma', '2027-03-02', '09:00', '10:00')).body.error, 'week_submitted');
  assert.equal((await ok(as('emma', 'week/take-back', { week: WEEK }))).status, 'open');
  const { revision } = await submitted('emma');
  assert.equal((await as('mia', 'people/emma/send-back', { week: WEEK, revision })).status, 400);
  const back = await ok(as('mia', 'people/emma/send-back', { week: WEEK, revision, reason: 'Friday is missing' }));
  assert.deepEqual([back.status, back.history.at(-1).reason], ['sent back', 'Friday is missing']);
  await ok(add('emma', '2027-03-05', '09:00', '10:00'));
  assert.equal((await approved('emma')).seconds, 4 * 3600);
});

test('approve against take back and change at the same moment', async () => {
  for (let round = 0; round < 12; round++) {
    const id = `racer-${round}`;
    keys[id] = (await ok(admin('people', { id, name: id, role: 'member', zone: 'UTC' }))).key;
    const { entry } = await ok(add(id, '2027-03-01', '09:00', '12:00', { note: 'before' }));
    const { revision } = await submitted(id);
    writeTogether(2);
    const [approve, edit] = await Promise.all([as('mia', `people/${id}/approve`, { week: WEEK, revision }), (async () => {
      const back = await as(id, 'week/take-back', { week: WEEK });
      return back.status === 200 ? as(id, `entries/${entry}`, { note: 'after' }) : back;
    })()]);
    fake.intercept = async () => undefined;
    const sheet = await week(id);
    assert.deepEqual([approve.status, edit.status].sort(), [200, 409], 'one of them wins');
    if (approve.status === 200) {
      assert.deepEqual([sheet.status, sheet.days[0].parts[0].note], ['approved', 'before']);
    } else {
      assert.deepEqual([sheet.status, sheet.days[0].parts[0].note], ['open', 'after']);
    }
  }

});

test('a manager approves only what was on the screen', async () => {
  await ok(add('emma', '2027-03-01', '09:00', '12:00'));
  const { revision } = await submitted('emma');
  await ok(as('emma', 'week/take-back', { week: WEEK }));
  await ok(add('emma', '2027-03-02', '09:00', '17:00'));
  const again = await submitted('emma');
  assert.equal((await as('mia', 'people/emma/approve', { week: WEEK, revision })).body.error, 'week_changed');
  await ok(as('mia', 'people/emma/approve', { week: WEEK, revision: again.revision }));
  await ok(as('mia', 'people/emma/approve', { week: WEEK, revision: again.revision })); // sent again
  assert.equal((await as('max', 'people/emma/approve', { week: WEEK, revision: again.revision })).body.error, 'not_submitted');
  assert.deepEqual(kinds('emma').filter((k) => k === 'approved'), ['approved']);
});

test('submit: only what was on the screen, not with a running timer, not in the future', async () => {
  const { revision } = await week('emma');
  const { timer } = await ok(start('emma'));
  assert.equal((await as('emma', 'week/submit', { week: WEEK, revision })).body.error, 'week_changed');
  const now = (await week('emma')).revision;
  assert.equal((await as('emma', 'week/submit', { week: WEEK, revision: now })).body.error, 'timer_running');
  assert.equal((await as('emma', 'week/submit', { week: '2027-03-08', revision: 0 })).status, 400);
  assert.equal((await as('emma', 'week/submit', { week: '2027-03-02', revision: 0 })).status, 400);
  // A week from before the timer can be submitted.
  await ok(as('emma', 'week/submit', { week: '2027-02-22', revision: 0 }));
  await ok(stop('emma', timer.no));
  await submitted('emma');
});

test('nobody sees or changes the sheet of someone else', async () => {
  await ok(add('emma', '2027-03-01', '09:00', '12:00', { note: 'secret' }));
  const { revision } = await submitted('emma');
  for (const route of [`people/emma/week?week=${WEEK}`, 'people/nobody/week', `people?week=${WEEK}`, 'waiting', 'projects/web/invoice?from=2027-03-01&to=2027-03-02', 'projects/web/csv?from=2027-03-01&to=2027-03-02']) {
    const { status, body } = await as('tom', route);
    assert.deepEqual([status, body.error], [403, 'not_manager'], route);
  }
  for (const action of ['approve', 'send-back']) assert.equal((await as('tom', `people/emma/${action}`, { week: WEEK, revision, reason: 'x' })).status, 403);
  // Naming someone else in the query or the body has no effect.
  const own = await ok(as('tom', `week?week=${WEEK}&person=emma&id=emma`));
  assert.deepEqual([own.person.id, own.seconds], ['tom', 0]);
  assert.ok(!JSON.stringify(own).includes('secret'));
  await submitted('mia');
  assert.equal((await as('mia', 'people/mia/approve', { week: WEEK, revision: 1 })).body.error, 'own_week');
  for (const key of ['', 'time_x', keys.emma.toLowerCase(), `${keys.emma}x`]) assert.equal((await call('GET', '/api/week', undefined, { 'x-access-key': key })).status, 401);
  await ok(admin('people/emma', { active: false }));
  assert.equal((await as('emma', 'week')).status, 401);
});

test('an entry over midnight is split into days, in the time zone of the person', async () => {
  at('2027-03-03T17:30:00Z'); // 23:00 in Kolkata, 17:30 in London
  const tom = (await ok(start('tom'))).timer.no;
  const emma = (await ok(start('emma'))).timer.no;
  at('2027-03-03T19:30:00Z');
  await ok(stop('tom', tom));
  await ok(stop('emma', emma));
  const a = await week('tom');
  assert.deepEqual(a.days.map((d) => d.seconds / 60), [0, 0, 60, 60, 0, 0, 0]);
  assert.deepEqual(a.days[3].parts.map((p) => [p.from, p.to, p.whole]), [['00:00:00', '01:00:00', false]]);
  assert.deepEqual((await week('emma')).days.map((d) => d.seconds / 60), [0, 0, 120, 0, 0, 0, 0]);
});

test('an entry over the end of a week counts in both weeks and is locked by both', async () => {
  at('2027-03-07T23:00:00Z'); // Sunday
  const { timer } = await ok(start('emma'));
  at('2027-03-08T01:30:00Z');
  const { entry } = await ok(stop('emma', timer.no));
  assert.equal((await week('emma')).seconds, 3600);
  assert.equal((await week('emma', '2027-03-08')).seconds, 5400);
  // Only the second week is locked, then only the first.
  await submitted('emma', '2027-03-08');
  assert.equal((await as('emma', `entries/${entry}`, { note: 'x' })).body.error, 'week_submitted');
  await ok(as('emma', 'week/take-back', { week: '2027-03-08' }));
  await approved('emma');
  // The second week is open, but the entry is part of an approved week.
  assert.equal((await as('emma', `entries/${entry}/remove`, {})).body.error, 'week_approved');
  assert.equal((await as('emma', `entries/${entry}`, { note: 'x' })).body.error, 'week_approved');
  assert.equal((await add('emma', '2027-03-08', '01:00', '01:30')).body.error, 'overlap');
  await approved('emma', '2027-03-08');
  const invoice = await ok(as('mia', 'projects/web/invoice?from=2027-03-01&to=2027-03-31'));
  assert.deepEqual(invoice.lines.map((l) => [l.day, l.seconds]), [['2027-03-07', 3600], ['2027-03-08', 5400]]);
});

test('the two nights when the clocks change', async () => {
  at('2027-03-28T00:30:00Z'); // 00:30 in London, half an hour before the change
  const spring = (await ok(start('emma'))).timer.no;
  at('2027-03-28T02:00:00Z'); // 03:00 on the clock
  assert.equal((await ok(stop('emma', spring))).seconds, 5400);
  const day = (await week('emma', '2027-03-22')).days[6];
  assert.deepEqual([day.hours, day.seconds, day.parts[0].from, day.parts[0].to], [23, 5400, '00:30:00', '03:00:00']);

  at('2027-11-01T12:00:00Z');
  const twice = await add('emma', '2027-10-31', '00:30', '01:30');
  assert.deepEqual([twice.status, twice.body.error, twice.body.field], [400, 'time_twice', 'to']);
  await ok(add('emma', '2027-10-31', '00:30', '01:30', { toPass: 'first' }));
  await ok(add('emma', '2027-10-31', '01:30', '02:30', { fromPass: 'first' }));
  const autumn = (await week('emma', '2027-10-25')).days[6];
  assert.deepEqual([autumn.hours, autumn.seconds], [25, 3600 + 7200]);
  assert.equal((await add('emma', '2027-10-31', '01:45', '01:50', { fromPass: 'second', toPass: 'second' })).body.error, 'overlap');
});

test('a timer of more than 24 hours has to be discarded', async () => {
  const { timer } = await ok(start('emma'));
  clock += 24 * 3600000 + 1000;
  assert.equal((await stop('emma', timer.no)).body.error, 'too_long');
  await ok(as('emma', 'timer/discard', { timer: timer.no }));
  await ok(start('emma'));
});

test('export: only approved weeks, only this project, and it says what is missing', async () => {
  await ok(add('emma', '2027-03-01', '09:00', '09:20', { note: 'Call' }));
  await ok(add('emma', '2027-03-01', '10:00', '10:20', { note: 'Call' }));
  await ok(add('emma', '2027-03-01', '11:00', '12:00', { project: 'support' }));
  await ok(add('emma', '2027-03-02', '09:00', '09:05', { note: '=1+1' }));
  await approved('emma');
  await ok(add('tom', '2027-03-01', '09:00', '11:00'));
  await submitted('tom');
  const query = 'from=2027-03-01&to=2027-03-31';
  const invoice = await ok(as('mia', `projects/web/invoice?${query}`));
  // 20 + 20 minutes are rounded together, and 5 minutes become 0.
  assert.deepEqual(invoice.lines.map((l) => [l.day, l.seconds, l.hours]), [['2027-03-01', 2400, 0.75], ['2027-03-02', 300, 0]]);
  assert.deepEqual(invoice.notApproved, [{ week: WEEK, person: 'tom', name: "tom O'Neil", status: 'submitted', seconds: 7200 }]);
  const { body, headers } = await as('mia', `projects/web/csv?${query}`);
  assert.equal(body.replace(/^\uFEFF/, ''), ['"Date","Person","Project","Time (h:mm:ss)","Hours (rounded)","Notes"',
    '"2027-03-01","emma O\'Neil","\'=Website","0:40:00","0.75","Call"', '"2027-03-02","emma O\'Neil","\'=Website","0:05:00","0.00","\'=1+1"', ''].join('\r\n'));
  assert.equal(headers.get('content-disposition'), 'attachment; filename="web-2027-03-01-to-2027-03-31.csv"');
  assert.deepEqual((await ok(as('mia', 'projects/web/invoice?from=2027-03-02&to=2027-03-02'))).lines.map((l) => l.day), ['2027-03-02']);
  for (const wrong of ['from=2027-03-02&to=2027-03-01', 'from=2027-01-01&to=2027-03-31', 'from=x&to=2027-03-31', '']) assert.equal((await as('mia', `projects/web/csv?${wrong}`)).status, 400);
  assert.equal((await as('mia', `projects/nope/csv?${query}`)).status, 404);
});

test('more than 300 rows of one week are all read', async () => {
  const people = Array.from({ length: 4 }, (_, i) => `person-${i}`);
  for (const id of people) keys[id] = (await ok(admin('people', { id, name: id, role: 'member', zone: 'UTC' }))).key;
  const first = Date.parse('2027-03-01T00:00:00Z');
  for (const id of people) {
    for (let no = 1; no <= 200; no++) {
      fake.rows.TimeLedger.push({ ROWID: `${id}${no}`, entry_key: `${id}.${no}`, person_id: id, entry_no: String(no), row_token: uuid(), event_kind: 'added', first_week: WEEK, last_week: WEEK,
        target_no: '0', project_id: 'web', start_ms: String(first + no * 60000), end_ms: String(first + (no + 1) * 60000), note_text: null, client_key: null, actor_id: id, created_ms: '1' });
    }
  }
  const overview = await ok(as('mia', `people?week=${WEEK}`));
  assert.deepEqual(overview.people.filter((p) => p.id.startsWith('person')).map((p) => p.seconds), [12000, 12000, 12000, 12000]);
});

test('something that happens between reading and writing is noticed', async () => {
  // Runs `other` once, completely, just after a change has read the week and before it writes.
  const meanwhile = (other) => {
    let done = false;
    fake.intercept = async ({ body }) => {
      if (done || !/first_week = '2027-03-01' AND person_id = 'emma'/.test(body?.query || '')) return;
      done = true;
      // The answer to this query is made before the other change, as if it was slow to arrive.
      const rows = [...fake.rows.TimeLedger];
      await other();
      const now = fake.rows.TimeLedger;
      fake.rows.TimeLedger = rows;
      setImmediate(() => { fake.rows.TimeLedger = now; });
    };
  };
  meanwhile(() => ok(start('emma')));
  assert.equal((await start('emma')).body.error, 'already_running');
  assert.deepEqual(kinds('emma'), ['started']);
  await ok(stop('emma', 1));

  const { entry } = await ok(add('emma', '2027-03-01', '09:00', '12:00'));
  const { revision } = await submitted('emma');
  meanwhile(async () => {
    await ok(as('emma', 'week/take-back', { week: WEEK }));
    await ok(as('emma', `entries/${entry}`, { note: 'after' }));
  });
  assert.equal((await as('mia', 'people/emma/approve', { week: WEEK, revision })).body.error, 'week_changed');
  await submitted('emma');
  meanwhile(async () => ok(as('mia', 'people/emma/approve', { week: WEEK, revision: (await week('emma')).revision })));
  assert.equal((await as('emma', 'week/take-back', { week: WEEK })).body.error, 'week_approved');
  assert.equal((await week('emma')).status, 'approved');
});

test('a decision counts only together with everything before it', async () => {
  // Between the two queries of a manager, an entry over the week's end is saved and the week is submitted.
  await ok(add('emma', '2027-03-01', '09:00', '10:00'));
  at('2027-03-07T23:30:00Z');
  const { timer } = await ok(start('emma'));
  at('2027-03-08T00:30:00Z');
  let done = false;
  fake.intercept = async ({ body }) => {
    if (done || !/last_week = '2027-03-01' AND person_id = 'emma'/.test(body?.query || '')) return;
    done = true;
    await ok(stop('emma', timer.no));
    await submitted('emma');
  };
  const seen = await ok(as('mia', `people/emma/week?week=${WEEK}`));
  assert.ok(done);
  assert.equal(seen.status, 'open', 'not "submitted" with a missing entry');
  assert.equal((await as('mia', 'people/emma/approve', { week: WEEK, revision: seen.revision })).body.error, 'week_changed');
});

test('wrong input', async () => {
  for (const more of [{ project: 'old' }, { project: 'nope' }, { project: undefined }, { note: 5 }, { note: 'x'.repeat(301) }, { key: 'x' }, { key: uuid().toUpperCase() }]) assert.equal((await start('emma', more)).status, 400, JSON.stringify(more).slice(0, 60));
  for (const more of [{ day: '2027-02-30' }, { from: '25:00' }, { fromPass: 'third' }, { key: undefined }]) assert.equal((await add('emma', '2027-03-01', '09:00', '10:00', more)).status, 400);
  assert.equal((await stop('emma', '1')).status, 400);
  assert.equal((await as('emma', "week?week=2027-03-01'")).status, 400);
  assert.equal((await call('POST', '/api/entries', '{}', { 'x-access-key': keys.emma, 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await as('emma', 'entries', '[]')).status, 400);
  assert.equal((await as('emma', 'entries', `"${'x'.repeat(9000)}"`)).status, 413);
  assert.equal((await as('emma', 'entries/1x', {})).status, 404);
  for (const route of ['constructor', 'toString', 'nope']) assert.equal((await as('emma', route, {})).status, 404, route);
  assert.equal(fake.rows.TimeLedger.length, 0);
});

test('people: admin key, fixed time zone, new key', async () => {
  assert.equal((await call('GET', '/api/admin/people')).status, 401);
  for (const more of [{ id: 'Emma2' }, { zone: 'Mars/Base' }, { zone: undefined }, { role: 'boss' }, { name: '' }]) {
    assert.equal((await admin('people', { id: 'new', name: 'New', role: 'member', zone: 'UTC', ...more })).status, 400, JSON.stringify(more));
  }
  assert.equal((await admin('people', { id: 'emma', name: 'E', role: 'member', zone: 'UTC' })).body.error, 'id_used');
  assert.equal((await admin('people/emma', { zone: 'UTC' })).status, 400);
  const old = keys.emma;
  const { key } = await ok(admin('people/emma', { newKey: true }));
  assert.equal((await as('emma', 'me')).status, 401);
  keys.emma = key;
  assert.equal((await ok(as('emma', 'me'))).zone, 'Europe/London');
  assert.ok(!JSON.stringify(fake.rows).includes(key) && !JSON.stringify(fake.rows).includes(old), 'only the hash is stored');
  adminKeyHash = undefined;
  assert.equal((await admin('people')).status, 503);
});

test('a limit of Data Store is answered with 503, other failures with 500 and no details', async () => {
  fake.intercept = async (c) => (c.path === '/query' ? { status: 429, code: 'TOO_MANY_REQUESTS' } : undefined);
  const busy = await as('emma', 'week');
  assert.deepEqual([busy.status, busy.body.error, busy.headers.get('retry-after')], [503, 'busy', '2']);
  // An insert that was refused is tried again.
  let refused = 0;
  fake.intercept = async (c) => (isRow(c) && refused++ < 2 ? { status: 429, code: 'TOO_MANY_REQUESTS' } : undefined);
  await ok(start('emma'));
  assert.deepEqual(kinds('emma'), ['started']);
  // A missing table gives INVALID_ID too. That must not look like a wrong key or a missing entry.
  fake.intercept = async () => ({ status: 404, code: 'INVALID_ID' });
  const broken = await as('emma', 'week');
  assert.deepEqual([broken.status, broken.body.error], [500, 'server_error']);
  assert.ok(!JSON.stringify(broken.body).includes('INVALID_ID'));
  assert.ok(logged.every((line) => !/oauthtoken|x-zc-/i.test(line)));
});

test('nothing is saved while entry_key is not unique', async () => {
  tables.TimeLedger.entry_key.unique = false;
  delete require.cache[STORE]; // it remembers that the columns were fine
  assert.equal((await start('emma')).status, 500);
  assert.match(logged.at(-1), /TimeLedger\.entry_key must exist and have "Is Unique" ticked/);
  assert.equal(fake.rows.TimeLedger.length, 0);
  tables.TimeLedger.entry_key.unique = true;
  await ok(start('emma'));
});

test('text from people never becomes HTML', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  await ok(add('emma', '2027-03-01', '09:00', '10:00', { note: evil }));
  const answer = await as('emma', `week?week=${WEEK}`);
  assert.equal(answer.body.days[0].parts[0].note, evil, 'kept as it was written');
  assert.match(answer.headers.get('content-type'), /^application\/json/);
  const { body, headers } = await call('GET', '/');
  const policy = headers.get('content-security-policy');
  assert.match(policy, /default-src 'none'/);
  assert.ok(!policy.includes('unsafe'));
  assert.ok(policy.includes(crypto.createHash('sha256').update(/<script>([\s\S]*)<\/script>/.exec(body)[1]).digest('base64')), 'the policy allows our own script');
  assert.doesNotMatch(fs.readFileSync(path.join(FUNCTION, 'page/page.js'), 'utf8'), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|\beval\b/);
});

test('the app and a scope are always passed to the SDK, and rows are only added', () => {
  const files = [path.join(FUNCTION, 'index.js'), ...fs.readdirSync(path.join(FUNCTION, 'lib')).map((f) => path.join(FUNCTION, 'lib', f))];
  const code = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.deepEqual([...code.matchAll(/new Datastore\((.*?)\)/g)].map((m) => m[1]), ['app']);
  assert.deepEqual([...code.matchAll(/zcAuth\.init\((.*?)\)/g)].map((m) => m[1]), ["req, { scope: 'admin' }"]);
  assert.doesNotMatch(code, /`(UPDATE|DELETE) |table\(LEDGER\)\.(update|delete)/);
});
