'use strict';
// The only file that talks to Catalyst.
const { setTimeout: sleep } = require('node:timers/promises');
const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');

const PEOPLE = 'TimePeople';
const LEDGER = 'TimeLedger';
const PAGE = 300; // the most rows ZCQL returns
const MAX_PAGES = 50;
const READ_ATTEMPTS = 4;
// The columns that must have "Is Unique" ticked. Without the one in TimeLedger,
// two tabs could start two timers and an approved week could still change.
const UNIQUE_COLUMNS = [[PEOPLE, 'person_id'], [PEOPLE, 'key_hash'], [LEDGER, 'entry_key']];
let uniqueColumnsChecked = false;

async function getStore(req) {
  // Admin scope, because callers have an access key and no Catalyst account. That
  // makes this function the only guard: call it with a person from identify(), or
  // after assertAdmin().
  const app = await zcAuth.init(req, { scope: 'admin' });
  // Always pass the app to the service class, so calls run with the scope you chose.
  const datastore = new Datastore(app);

  // Only SELECTs go through here, so a call that Data Store refuses with 429 can be repeated.
  async function query(table, zcql) {
    for (let attempt = 1; ; attempt++) {
      try {
        return ((await datastore.executeZCQLQuery(zcql)) || []).map((row) => row[table]);
      } catch (err) {
        if (err?.statusCode !== 429 || attempt === READ_ATTEMPTS) throw err;
        await sleep(attempt * 100 + Math.random() * 100);
      }
    }
  }

  // LIMIT counts from 1: "LIMIT 1,300" gives the first 300 rows, "LIMIT 301,300" the
  // next. The order is by a unique column that never changes. A row that is added
  // while we read can move another one to the next page, where we see it again.
  async function readAll(table, where, key) {
    const rows = new Map();
    for (let page = 0; page < MAX_PAGES; page++) {
      const found = await query(table, `SELECT * FROM ${table}${where} ORDER BY ${key} ASC LIMIT ${page * PAGE + 1},${PAGE}`);
      for (const row of found) rows.set(row[key], row);
      if (found.length < PAGE) return [...rows.values()];
    }
    throw new Error(`${table} has more rows than this app is made for`);
  }
  const ledger = async (where) => (await readAll(LEDGER, ` WHERE ${where}`, 'entry_key')).map(toRow);
  const newest = async (where) => (await query(LEDGER, `SELECT * FROM ${LEDGER} WHERE ${where} ORDER BY entry_no DESC LIMIT 1,1`)).map(toRow)[0];
  const person = async (where) => (await query(PEOPLE, `SELECT * FROM ${PEOPLE} WHERE ${where} LIMIT 1,1`)).map(toPerson)[0];

  return {
    async assertUniqueColumns() {
      if (uniqueColumnsChecked) return;
      for (const [table, name] of UNIQUE_COLUMNS) {
        const column = (await datastore.table(table).getAllColumns()).find((c) => c.column_name === name);
        if (!column || String(column.is_unique) !== 'true') throw new Error(`${table}.${name} must exist and have "Is Unique" ticked`);
      }
      uniqueColumnsChecked = true;
    },

    lastNo: async (id) => (await newest(`person_id = ${literal(id)}`))?.no || 0,
    lastTimerRow: (id) => newest(`person_id = ${literal(id)} AND event_kind IN ('started','stopped','discarded')`),
    row: async (id, no) => (await query(LEDGER, `SELECT * FROM ${LEDGER} WHERE entry_key = ${literal(`${id}.${int(no)}`)} LIMIT 1,1`)).map(toRow)[0],
    rowsAbout: (id, no) => ledger(`person_id = ${literal(id)} AND target_no = ${int(no)}`),
    rowByClientKey: (id, key) => newest(`person_id = ${literal(id)} AND client_key = ${literal(key)}`),
    // Rows that begin or end in a week, of one person or of everyone.
    beginIn: (week, id) => ledger(`first_week = ${literal(week)}${id ? ` AND person_id = ${literal(id)}` : ''}`),
    endIn: (week, id) => ledger(`last_week = ${literal(week)}${id ? ` AND person_id = ${literal(id)}` : ''}`),
    decisions: () => ledger("event_kind IN ('submitted','taken_back','approved','sent_back')"),

    // Rows in this table are added and never changed or deleted.
    insertRow: (r) => datastore.table(LEDGER).insertRow({
      entry_key: `${r.personId}.${r.no}`,
      person_id: r.personId,
      entry_no: r.no,
      row_token: r.token,
      event_kind: r.kind,
      first_week: r.firstWeek,
      last_week: r.lastWeek,
      target_no: r.target || 0,
      actor_id: r.actorId,
      created_ms: r.at,
      // Left out when there is nothing to say.
      ...(r.project && { project_id: r.project }),
      ...(r.start && { start_ms: r.start }),
      ...(r.end && { end_ms: r.end }),
      ...(r.note && { note_text: r.note }),
      ...(r.clientKey && { client_key: r.clientKey }),
    }),

    listPeople: async () => (await readAll(PEOPLE, '', 'person_id')).map(toPerson),
    findPerson: (id) => person(`person_id = ${literal(id)}`),
    findPersonByKeyHash: (hash) => person(`key_hash = ${literal(hash)}`),
    insertPerson: (p) => datastore.table(PEOPLE).insertRow(fromPerson(p)),
    // The last write wins. That is fine here, because only the admin does this.
    updatePerson: (rowId, patch) => datastore.table(PEOPLE).updateRow({ ROWID: rowId, ...fromPerson(patch) }),
  };
}

// ZCQL has no bind parameters. Only IDs, dates, hashes and numbers are ever put into
// a query, so refuse everything else instead of trying to escape it.
function literal(value) {
  if (typeof value !== 'string' || !/^[a-z0-9.-]{1,64}$/.test(value)) throw new Error('Unsafe value for a ZCQL query');
  return `'${value}'`;
}
function int(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Unsafe number for a ZCQL query');
  return String(value);
}

const fromPerson = (p) => ({
  ...(p.id !== undefined && { person_id: p.id }),
  ...(p.name !== undefined && { person_name: p.name }),
  ...(p.role !== undefined && { person_role: p.role }),
  ...(p.zone !== undefined && { time_zone: p.zone }),
  ...(p.keyHash !== undefined && { key_hash: p.keyHash }),
  ...(p.active !== undefined && { person_state: p.active ? 'active' : 'inactive' }),
});
const toPerson = (r) => ({
  rowId: String(r.ROWID), id: r.person_id, name: r.person_name || '', role: r.person_role, zone: r.time_zone, keyHash: r.key_hash, active: r.person_state === 'active',
});

// Data Store returns numbers as text, so convert them here.
const toRow = (r) => ({
  personId: r.person_id,
  no: Number(r.entry_no),
  token: r.row_token,
  kind: r.event_kind,
  firstWeek: r.first_week,
  lastWeek: r.last_week,
  target: Number(r.target_no) || 0,
  project: r.project_id || '',
  start: Number(r.start_ms) || 0,
  end: Number(r.end_ms) || 0,
  note: r.note_text || '',
  clientKey: r.client_key || '',
  actorId: r.actor_id || '',
  at: Number(r.created_ms),
});

module.exports = { getStore };
