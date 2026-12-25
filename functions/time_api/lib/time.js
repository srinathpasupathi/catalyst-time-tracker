'use strict';
// The use cases. `store` is what lib/store.js returns.
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { AppError, bad } = require('./errors');
const { local, addDays, mondayOf, weekOf, startOfDay, weekEnd, parseDay, parseWeek, parseTimes } = require('./zone');
const { combine, replay, splitDays, overlap, DamagedLedger, STATUS } = require('./ledger');
const { rounded, toCsv } = require('./export');

const MAX_ATTEMPTS = 15;
const MAX_ENTRIES_PER_WEEK = 300;
const MAX_TIMER_HOURS = 24;
const MAX_EXPORT_DAYS = 62;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PERSON_ID = /^[a-z][a-z0-9-]{1,29}$/;

function parseText(value, name, min, max) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw bad(`${name} must be text`);
  const clean = value.toWellFormed().replace(/\p{Cc}/gu, ' ').trim();
  if (clean.length < min) throw bad(`${name} is required`);
  // Check here: do not rely on the column to refuse a text that is too long.
  if (clean.length > max) throw bad(`${name} can have at most ${max} characters`);
  return clean;
}
function parsePersonId(value) {
  // Lower case only: ZCQL "=" ignores case, a unique column does not.
  if (typeof value !== 'string' || !PERSON_ID.test(value)) throw bad('id must have 2 to 30 lower-case letters, digits or hyphens, and start with a letter');
  return value;
}
function parseKey(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw bad('key must be a lower-case UUID');
  return value;
}
function parseNo(value, name) {
  if (!Number.isInteger(value) || value < 0 || value > 1e9) throw bad(`${name} must be a whole number`);
  return value;
}

function createTime({ store, team, now: clock = Date.now }) {
  // Whole seconds, so that sums on the page and in the export are exact.
  const now = () => Math.floor(clock() / 1000) * 1000;

  // Reads one week of one person. Rows can be added between the two queries, so a
  // row about an entry that we did not see means: read again.
  async function readWeek(personId, week) {
    for (let attempt = 1; ; attempt++) {
      const begin = await store.beginIn(week, personId);
      const end = await store.endIn(week, personId);
      try {
        return replay(combine(begin, end));
      } catch (err) {
        if (!(err instanceof DamagedLedger) || attempt === 3) throw err;
      }
    }
  }

  // The one way to change anything. All rows of a person share one row of numbers.
  // We read the last number first, then let `decide` look at everything it needs,
  // and add the next number. entry_key is unique, so if anything happened to this
  // person meanwhile (another tab, a manager), the number is taken, and `decide`
  // runs again and sees it.
  async function change(personId, actorId, decide) {
    await store.assertUniqueColumns();
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const last = await store.lastNo(personId);
      const wanted = await decide();
      if (wanted.done) return wanted.done; // nothing to add
      const row = { token: randomUUID(), personId, actorId, at: clock(), ...wanted, no: last + 1 };
      try {
        await store.insertRow(row);
        return row;
      } catch (err) {
        // The SDK repeats an insert after a connection error, so the "duplicate" can
        // be our own row: the token tells.
        const saved = await store.row(personId, row.no);
        if (saved?.token === row.token) return row;
        if (!saved && err?.statusCode !== 429) throw err;
        await sleep(Math.random() * 40 * attempt);
      }
    }
    throw new AppError(503, 'busy', 'Too many changes at the same moment. It is safe to try again.');
  }

  function assertOpen(state) {
    if (state.status === 'approved') throw new AppError(409, 'week_approved', 'This week is approved and cannot be changed');
    if (state.status === 'submitted') throw new AppError(409, 'week_submitted', 'This week is submitted. Take it back first.');
  }
  function parseProject(id) {
    const project = team.projects.find((p) => p.id === id);
    if (!project?.active) throw bad('Choose a project from the list');
    return project.id;
  }
  const running = async (personId) => {
    const row = await store.lastTimerRow(personId);
    return row?.kind === 'started' ? row : undefined;
  };
  const weeksOf = (start, end, zone) => ({ firstWeek: weekOf(start, zone), lastWeek: weekOf(end - 1000, zone) });
  const clock5 = (ms, zone) => local(ms, zone).time.slice(0, 5);

  // ---- timer ----

  async function start(person, body) {
    const project = parseProject(body.project);
    const note = parseText(body.note, 'note', 0, 300);
    const clientKey = parseKey(body.key);
    const row = await change(person.id, person.id, async () => {
      // Sent again after a lost answer: this timer was started already.
      const same = await store.rowByClientKey(person.id, clientKey);
      const timer = await running(person.id);
      if (same && timer?.no === same.no) return { done: same };
      if (same) throw new AppError(409, 'already_finished', 'This timer was started and is already finished');
      if (timer) throw new AppError(409, 'already_running', `A timer is running since ${clock5(timer.start, person.zone)}`);
      const week = weekOf(now(), person.zone);
      const state = await readWeek(person.id, week);
      assertOpen(state);
      // The clocks of two servers can differ a little. Never begin before the last entry ended.
      const begin = Math.max(now(), ...[...state.entries.values()].map((e) => e.end));
      return { kind: 'started', project, note, clientKey, start: begin, firstWeek: week, lastWeek: week };
    });
    return { timer: presentTimer(row, person.zone) };
  }

  // The page says which timer it means. So an old tab cannot stop a newer timer.
  async function finish(person, body, kind) {
    const no = parseNo(body.timer, 'timer');
    const row = await change(person.id, person.id, async () => {
      const timer = await running(person.id);
      if (timer?.no !== no) {
        const earlier = (await store.rowsAbout(person.id, no)).find((r) => r.kind === 'stopped' || r.kind === 'discarded');
        if (earlier?.kind === kind) return { done: earlier };
        throw earlier ? new AppError(409, 'already_finished', `This timer was already ${earlier.kind}`) : new AppError(404, 'not_found', 'No such timer');
      }
      if (kind === 'discarded') return { kind, target: no, firstWeek: timer.firstWeek, lastWeek: timer.lastWeek };
      const end = Math.max(now(), timer.start + 1000);
      if (end - timer.start > MAX_TIMER_HOURS * 3600000) {
        throw new AppError(409, 'too_long', `This timer runs for more than ${MAX_TIMER_HOURS} hours. Discard it and enter the time by hand.`);
      }
      // A week with a running timer cannot be submitted, so both weeks are still open here.
      return { kind, target: no, project: timer.project, note: timer.note, start: timer.start, end, ...weeksOf(timer.start, end, person.zone) };
    });
    return { finished: no, ...(kind === 'stopped' && { entry: row.no, seconds: (row.end - row.start) / 1000 }) };
  }

  const presentTimer = (row, zone) => row && { no: row.no, project: row.project, note: row.note, startedAt: new Date(row.start).toISOString(), from: clock5(row.start, zone) };

  // ---- entries by hand ----

  async function assertFree(person, { start: from, end: to }, states, except) {
    if (to > now()) throw bad('An entry cannot end in the future');
    const clash = states.map((state) => overlap(state.entries, from, to, except)).find(Boolean);
    if (clash) throw new AppError(409, 'overlap', `This overlaps with your entry from ${clock5(clash.start, person.zone)} to ${clock5(clash.end, person.zone)}`);
    const timer = await running(person.id);
    if (timer && to > timer.start) throw new AppError(409, 'overlap', `This overlaps with the timer that is running since ${clock5(timer.start, person.zone)}`);
  }

  async function add(person, body) {
    const wanted = { project: parseProject(body.project), note: parseText(body.note, 'note', 0, 300), ...parseTimes(body, person.zone) };
    const clientKey = parseKey(body.key);
    const row = await change(person.id, person.id, async () => {
      const same = await store.rowByClientKey(person.id, clientKey);
      if (same) {
        if (['project', 'note', 'start', 'end'].every((name) => same[name] === wanted[name])) return { done: same };
        throw new AppError(409, 'key_reused', 'Your last entry was saved already. Look at the week before you add another one.');
      }
      const weeks = weeksOf(wanted.start, wanted.end, person.zone);
      const state = await readWeek(person.id, weeks.firstWeek);
      assertOpen(state);
      if (state.entries.size >= MAX_ENTRIES_PER_WEEK) throw new AppError(409, 'too_many', `At most ${MAX_ENTRIES_PER_WEEK} entries a week`);
      await assertFree(person, wanted, [state]);
      return { kind: 'added', clientKey, ...wanted, ...weeks };
    });
    return { entry: row.no };
  }

  // Reads an entry with the weeks it belongs to. An entry that crosses the end of a
  // week belongs to two, and both must be open.
  async function readEntry(person, no) {
    const row = await store.row(person.id, no);
    if (!row || (row.kind !== 'added' && row.kind !== 'stopped')) throw new AppError(404, 'not_found', 'No such entry');
    const { firstWeek, lastWeek } = row;
    const states = [await readWeek(person.id, firstWeek)];
    if (lastWeek !== firstWeek) states.push(await readWeek(person.id, lastWeek));
    states.forEach(assertOpen);
    return { entry: states[0].entries.get(no), states, weeks: { firstWeek, lastWeek } };
  }

  async function edit(person, no, body) {
    const given = (name) => body[name] !== undefined;
    const times = given('day') || given('from') || given('to') ? parseTimes(body, person.zone) : undefined;
    if (!times && !given('project') && !given('note')) throw bad('Send project, note, or day, from and to');
    const note = given('note') ? parseText(body.note, 'note', 0, 300) : undefined;
    await change(person.id, person.id, async () => {
      const { entry, states, weeks } = await readEntry(person, no);
      if (!entry) throw new AppError(404, 'not_found', 'This entry was removed');
      const wanted = {
        project: given('project') && body.project !== entry.project ? parseProject(body.project) : entry.project,
        note: note ?? entry.note, start: times?.start ?? entry.start, end: times?.end ?? entry.end,
      };
      if (Object.keys(wanted).every((name) => wanted[name] === entry[name])) return { done: entry };
      if (times) {
        const next = weeksOf(times.start, times.end, person.zone);
        if (next.firstWeek !== weeks.firstWeek || next.lastWeek !== weeks.lastWeek) {
          throw new AppError(409, 'other_week', 'An entry cannot move to another week. Remove it and add a new one.');
        }
        await assertFree(person, times, states, no);
      }
      return { kind: 'changed', target: no, ...wanted, ...weeks };
    });
    return { entry: no };
  }

  async function remove(person, no) {
    await change(person.id, person.id, async () => {
      const { entry, weeks } = await readEntry(person, no);
      return entry ? { kind: 'removed', target: no, ...weeks } : { done: true };
    });
    return { removed: no };
  }

  // ---- weeks ----

  function assertSeen(state, revision) {
    if (state.revision !== revision) throw new AppError(409, 'week_changed', 'This week has changed since you loaded it. Load it again.');
  }

  async function submit(person, body) {
    const week = parseWeek(body.week);
    const revision = parseNo(body.revision, 'revision');
    if (startOfDay(week, person.zone) > now()) throw bad('This week has not begun');
    await change(person.id, person.id, async () => {
      const state = await readWeek(person.id, week);
      if (state.status === 'submitted') return { done: true };
      assertOpen(state);
      assertSeen(state, revision);
      const timer = await running(person.id);
      if (timer && timer.start < weekEnd(week, person.zone)) throw new AppError(409, 'timer_running', 'Stop the timer first');
      return { kind: 'submitted', firstWeek: week, lastWeek: week };
    });
    return sheet(person, { week });
  }

  async function takeBack(person, body) {
    const week = parseWeek(body.week);
    await change(person.id, person.id, async () => {
      const state = await readWeek(person.id, week);
      if (state.status === 'approved') assertOpen(state);
      if (state.status !== 'submitted') return { done: true };
      return { kind: 'taken_back', firstWeek: week, lastWeek: week };
    });
    return sheet(person, { week });
  }

  function assertManager(person) {
    if (!person.isManager) throw new AppError(403, 'not_manager', 'Only managers can do this');
  }
  async function findOther(manager, id) {
    assertManager(manager);
    const person = PERSON_ID.test(id) ? await store.findPerson(id) : undefined;
    if (!person) throw new AppError(404, 'not_found', 'No such person');
    return person;
  }

  // The manager decides about the revision that was on the screen, and about nothing else.
  async function decide(manager, id, action, body) {
    const person = await findOther(manager, id);
    if (person.id === manager.id) throw new AppError(403, 'own_week', 'Another manager has to decide about your week');
    const week = parseWeek(body.week);
    const revision = parseNo(body.revision, 'revision');
    const kind = action === 'approve' ? 'approved' : 'sent_back';
    const note = parseText(body.reason, 'A reason', kind === 'sent_back' ? 1 : 0, 300);
    await change(person.id, manager.id, async () => {
      const state = await readWeek(person.id, week);
      const last = state.history.at(-1);
      // The same manager sends the same thing again: nothing to do.
      if (last?.kind === kind && last.actorId === manager.id && last.note === note && state.revision === last.no) return { done: true };
      if (state.status !== 'submitted') throw new AppError(409, 'not_submitted', state.status === 'approved' ? 'This week is already approved' : 'This week is not submitted any more');
      assertSeen(state, revision);
      return { kind, note, firstWeek: week, lastWeek: week };
    });
    return sheet(person, { week });
  }

  async function sheet(person, query) {
    const week = query.week === undefined ? weekOf(now(), person.zone) : parseWeek(query.week);
    const state = await readWeek(person.id, week);
    const days = splitDays(state, week, person.zone);
    return {
      person: { id: person.id, name: person.name, zone: person.zone },
      week, status: state.status, revision: state.revision,
      seconds: days.reduce((sum, d) => sum + d.seconds, 0),
      days: days.map(({ day, hours, seconds, parts }) => ({
        day, hours, seconds,
        parts: parts.map(({ entry, start: from, end: to, seconds: length }) => ({
          entry: entry.no, project: entry.project, note: entry.note, byHand: entry.byHand,
          from: local(from, person.zone).time, to: local(to, person.zone).time, seconds: length,
          whole: from === entry.start && to === entry.end, // false if the entry crosses midnight
        })),
      })),
      history: state.history.map((r) => ({ event: STATUS[r.kind] === 'open' ? 'taken back' : STATUS[r.kind], by: r.actorId, at: new Date(r.at).toISOString(), ...(r.note && { reason: r.note }) })),
    };
  }

  const timer = async (person) => ({ timer: presentTimer(await running(person.id), person.zone) || null });
  const sheetOf = async (manager, id, query) => sheet(await findOther(manager, id), query);

  // Weeks that wait for a decision, oldest first.
  async function waiting(manager) {
    assertManager(manager);
    const names = new Map((await store.listPeople()).map((p) => [p.id, p.name]));
    const last = new Map();
    for (const row of (await store.decisions()).sort((a, b) => a.no - b.no)) last.set(`${row.firstWeek} ${row.personId}`, row);
    return {
      waiting: [...last].filter(([, row]) => row.kind === 'submitted').sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([, row]) => ({ week: row.firstWeek, person: row.personId, name: names.get(row.personId) || row.personId, canDecide: row.personId !== manager.id })),
    };
  }

  // Everyone's rows of one week, as one state for each person.
  async function readWeekOfAll(week) {
    const byPerson = (rows) => Map.groupBy(rows, (r) => r.personId);
    const begin = byPerson(await store.beginIn(week));
    const end = byPerson(await store.endIn(week));
    const result = new Map();
    for (const id of new Set([...begin.keys(), ...end.keys()])) {
      try {
        result.set(id, replay(combine(begin.get(id) || [], end.get(id) || [])));
      } catch (err) {
        if (!(err instanceof DamagedLedger)) throw err;
        result.set(id, await readWeek(id, week)); // rows were added while we read
      }
    }
    return result;
  }

  async function overview(manager, query) {
    assertManager(manager);
    const week = parseWeek(query.week);
    const people = (await store.listPeople()).filter((p) => p.active);
    const states = await readWeekOfAll(week);
    return {
      week,
      people: people.map(({ id, name, zone }) => {
        const state = states.get(id) || replay([]);
        return { id, name, status: state.status, seconds: splitDays(state, week, zone).reduce((sum, d) => sum + d.seconds, 0) };
      }),
    };
  }

  // Only approved weeks are in the lines. The rest is listed, so that nobody sends
  // an invoice without knowing what is missing.
  async function invoice(manager, projectId, query) {
    assertManager(manager);
    const project = team.projects.find((p) => p.id === projectId);
    if (!project) throw new AppError(404, 'not_found', 'No such project');
    const from = parseDay(query.from, 'from');
    const to = parseDay(query.to, 'to');
    if (from > to || addDays(from, MAX_EXPORT_DAYS) <= to) throw bad(`Choose 1 to ${MAX_EXPORT_DAYS} days`);
    const people = new Map((await store.listPeople()).map((p) => [p.id, p]));
    const lines = [];
    const missing = [];
    for (let week = mondayOf(from); week <= to; week = addDays(week, 7)) {
      for (const [id, state] of await readWeekOfAll(week)) {
        const { name, zone } = people.get(id) || { name: id, zone: 'UTC' };
        const found = [];
        for (const { day, parts } of splitDays(state, week, zone)) {
          const own = parts.filter((p) => p.entry.project === projectId);
          if (day < from || day > to || !own.length) continue;
          found.push({ day, person: id, name, seconds: own.reduce((sum, p) => sum + p.seconds, 0), notes: [...new Set(own.map((p) => p.entry.note).filter(Boolean))] });
        }
        if (state.status === 'approved') lines.push(...found.map((l) => ({ ...l, hours: rounded(l.seconds, team.rounding) })));
        else if (found.length) missing.push({ week, person: id, name, status: state.status, seconds: found.reduce((sum, l) => sum + l.seconds, 0) });
      }
    }
    const order = (l) => `${l.day} ${l.person}`;
    lines.sort((a, b) => (order(a) < order(b) ? -1 : 1));
    return {
      project: { id: project.id, name: project.name }, from, to, rounding: team.rounding, lines, notApproved: missing,
      seconds: lines.reduce((sum, l) => sum + l.seconds, 0),
      // In hundredths, because sums of 0.05 or 0.1 are not exact in JavaScript.
      hours: lines.reduce((sum, l) => sum + Math.round(l.hours * 100), 0) / 100,
    };
  }
  async function csv(manager, projectId, query) {
    const { project, from, to, lines } = await invoice(manager, projectId, query);
    return { name: `${project.id}-${from}-to-${to}.csv`, text: toCsv(lines, project) };
  }

  return {
    timer, start, stop: (person, body) => finish(person, body, 'stopped'), discard: (person, body) => finish(person, body, 'discarded'),
    add, edit, remove, sheet, submit, takeBack, sheetOf, decide, waiting, overview, invoice, csv,
  };
}

module.exports = { createTime, parseText, parsePersonId };
