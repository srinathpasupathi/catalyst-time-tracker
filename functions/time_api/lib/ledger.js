'use strict';
// What the rows of one person mean for one week. No Catalyst calls, no I/O.
//
// Rows are only ever added, with the numbers 1, 2, 3 and so on for each person.
// Entries and the status of a week are worked out here from the rows.
const { startOfDay, weekDays, addDays } = require('./zone');

const STATUS = { submitted: 'submitted', taken_back: 'open', approved: 'approved', sent_back: 'sent back' };

class DamagedLedger extends Error {}

// Two queries give the rows of a week: those that begin in it and those that end in
// it. They run one after the other, so the second can see newer rows. A decision
// about the week counts only if the first query saw it. Then all rows before it
// were there for both queries, and nothing below that decision is missing.
function combine(begin, end) {
  const rows = new Map(begin.map((row) => [row.no, row]));
  for (const row of end) if (!rows.has(row.no) && !(row.kind in STATUS)) rows.set(row.no, row);
  return [...rows.values()].sort((a, b) => a.no - b.no);
}

function replay(rows) {
  const state = { status: 'open', revision: rows.at(-1)?.no || 0, entries: new Map(), history: [] };
  for (const row of rows) {
    if (row.kind in STATUS) {
      state.status = STATUS[row.kind];
      state.history.push(row);
    } else if (row.kind === 'added' || row.kind === 'stopped') {
      state.entries.set(row.no, { ...row, byHand: row.kind === 'added' });
    } else if (row.kind === 'changed' || row.kind === 'removed') {
      const entry = state.entries.get(row.target);
      if (!entry) throw new DamagedLedger(`row ${row.no} is about entry ${row.target}, which is missing`);
      if (row.kind === 'removed') state.entries.delete(row.target);
      else state.entries.set(row.target, { ...entry, project: row.project, note: row.note, start: row.start, end: row.end, byHand: true });
    }
  }
  state.locked = state.status === 'submitted' || state.status === 'approved';
  return state;
}

// Cuts the entries at each midnight of the person's time zone.
function splitDays(state, week, zone) {
  const entries = [...state.entries.values()].sort((a, b) => a.start - b.start);
  return weekDays(week).map((day) => {
    const from = startOfDay(day, zone);
    const to = startOfDay(addDays(day, 1), zone);
    const parts = entries.filter((e) => e.start < to && e.end > from)
      .map((entry) => ({ entry, start: Math.max(entry.start, from), end: Math.min(entry.end, to) }))
      .map((part) => ({ ...part, seconds: (part.end - part.start) / 1000 }));
    return { day, hours: (to - from) / 3600000, seconds: parts.reduce((sum, p) => sum + p.seconds, 0), parts };
  });
}

const overlap = (entries, start, end, except) => [...entries.values()].find((e) => e.no !== except && e.start < end && start < e.end);

module.exports = { combine, replay, splitDays, overlap, DamagedLedger, STATUS };
