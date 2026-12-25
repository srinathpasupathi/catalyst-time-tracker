'use strict';
// A small in-memory stand-in for the Catalyst REST calls that lib/store.js makes.
// It lets the real @zcatalyst packages run in tests and in `npm run dev`.
// It copies these behaviours: unique columns, "=" that ignores case, LIMIT that
// counts from 1 and stops at 300, at most five conditions, a DELETE that removes
// at most 300 rows, and numbers that come back as text.
// It is not proof of how the real service behaves.
const http = require('node:http');

const MAX_ROWS = 300;
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

function createFakeCatalyst({ tables }) {
  const fake = {
    rows: Object.fromEntries(Object.keys(tables).map((name) => [name, []])),
    log: [],
    // Tests can set this to break things: return 'drop' to do the work and lose
    // the answer, or { status, code } to refuse. May be async.
    intercept: async () => undefined,
  };
  let nextId = 9007199254740993n; // too large for a JavaScript number, on purpose

  function checkRow(table, row, others) {
    for (const [column, value] of Object.entries(row)) {
      const spec = tables[table][column];
      if (!spec) throw fail(400, 'INVALID_COLUMN', `No column ${column} in ${table}`);
      if (spec.max && String(value).length > spec.max) throw fail(400, 'INVALID_INPUT', `${column} is too long`);
      if (spec.int && !/^-?\d+$/.test(String(value))) throw fail(400, 'INVALID_INPUT', `${column} is not a number`);
      if (spec.unique && others.some((r) => r[column] === String(value))) {
        throw fail(409, 'DUPLICATE_VALUE', 'The value you have entered already exists. Please provide a different value.');
      }
    }
    for (const [column, spec] of Object.entries(tables[table])) {
      if (spec.unique && !row[column]) throw fail(403, 'MANDATORY_MISSING', `${column} is mandatory`);
    }
  }

  function matching(table, where) {
    let rows = fake.rows[table];
    const parts = where ? where.split(' AND ') : [];
    if (parts.length > 5) throw fail(400, 'ZCQL_ERROR', 'Too many conditions');
    for (const part of parts) {
      const [, column, one, list] = /^(\w+) (?:= ('[^']*'|\d+)|IN \(('[^']*'(?:, ?'[^']*')*)\))$/.exec(part) || [];
      if (!column || !(column in tables[table])) throw fail(400, 'ZCQL_ERROR', `The fake cannot run: ${part}`);
      const wanted = (one || list).split(/, ?/).map((text) => text.replaceAll("'", '').toLowerCase());
      rows = rows.filter((r) => wanted.includes(String(r[column]).toLowerCase()));
    }
    return [...rows];
  }

  function query(sql) {
    const removal = /^DELETE FROM (\w+) WHERE (.+)$/.exec(sql);
    if (removal && fake.rows[removal[1]]) {
      const [, table, where] = removal;
      const gone = new Set(matching(table, where).slice(0, MAX_ROWS));
      fake.rows[table] = fake.rows[table].filter((r) => !gone.has(r));
      return [{ [table]: { DELETED_ROWS_COUNT: String(gone.size) } }];
    }
    const m = /^SELECT (.+?) FROM (\w+)(?: WHERE (.+?))?(?: ORDER BY (\w+) (ASC|DESC))?(?: LIMIT (\d+),(\d+))?$/.exec(sql);
    if (!m || !fake.rows[m[2]]) throw fail(400, 'ZCQL_ERROR', `The fake cannot run: ${sql}`);
    const [, columns, table, where, order, direction, from = '1', limit = String(MAX_ROWS)] = m;
    if (Number(limit) > MAX_ROWS) throw fail(400, 'ZCQL_ERROR', 'ZCQL CANNOT HAVE MORE THAN 300 ROWS in LIMIT');
    const rows = matching(table, where).reverse(); // no order that code could rely on by accident
    if (columns === 'COUNT(ROWID)') return [{ [table]: { 'COUNT(ROWID)': String(rows.length) } }];
    if (order) {
      if (!tables[table][order]) throw fail(400, 'INVALID_COLUMN', `No column ${order}`);
      const value = (r) => (tables[table][order].int ? Number(r[order]) : r[order]);
      const sign = direction === 'DESC' ? -1 : 1;
      rows.sort((a, b) => sign * (value(a) < value(b) ? -1 : value(a) > value(b) ? 1 : 0));
    }
    const start = Math.max(Number(from), 1) - 1;
    const names = columns === '*' ? undefined : columns.split(', ');
    for (const name of names || []) if (!tables[table][name]) throw fail(400, 'INVALID_COLUMN', `No column ${name}`);
    return rows.slice(start, start + Number(limit)).map((r) => ({ [table]: names ? Object.fromEntries(names.map((n) => [n, r[n]])) : { ...r } }));
  }

  // Data Store answers with text, so the fake does too. Empty cells are null.
  function saved(table, row) {
    const cells = Object.keys(tables[table]).map((column) => [column, row[column] === undefined || row[column] === null || row[column] === '' ? null : String(row[column])]);
    return { ...Object.fromEntries(cells), ROWID: String(nextId++) };
  }

  function run(method, path, body, auth) {
    // Table permissions are switched off for app users, as the README asks.
    if (auth !== 'Zoho-oauthtoken admin') throw fail(401, 'NO_ACCESS', 'No permission');
    if (path === '/query' && method === 'POST') return query(body.query);
    const [, table, what] = /^\/table\/(\w+)\/(\w+)$/.exec(path) || [];
    const rows = fake.rows[table];
    if (!rows) throw fail(404, 'INVALID_ID', 'No such table');
    if (what === 'column' && method === 'GET') {
      return Object.entries(tables[table]).map(([column_name, s]) => ({ column_name, is_unique: Boolean(s.unique) }));
    }
    if (what === 'row' && method === 'POST') {
      const added = [];
      for (const row of body) {
        checkRow(table, row, [...rows, ...added]);
        added.push(saved(table, row));
      }
      rows.push(...added);
      return added.map((row) => ({ ...row }));
    }
    if (what === 'row' && method === 'PATCH') {
      return body.map(({ ROWID, ...patch }) => {
        const row = rows.find((r) => r.ROWID === String(ROWID));
        if (!row) throw fail(404, 'INVALID_ID', 'No such row');
        checkRow(table, { ...Object.fromEntries(Object.entries(row).filter(([k, v]) => k !== 'ROWID' && v !== null)), ...patch }, rows.filter((r) => r !== row));
        return { ...Object.assign(row, Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, String(v)]))) };
      });
    }
    throw fail(400, 'BAD_REQUEST', `The fake does not know ${method} ${path}`);
  }

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
    const path = new URL(req.url, 'http://local').pathname.replace(/^\/baas\/v1\/project\/\w+/, '');
    const call = { method: req.method, path, body };
    fake.log.push(call);
    let status = 200;
    let answer;
    const verdict = await fake.intercept(call);
    try {
      if (verdict?.status) throw fail(verdict.status, verdict.code, 'Injected failure');
      answer = { status: 'success', data: run(req.method, path, body, req.headers.authorization || '') };
    } catch (err) {
      status = err.status || 500;
      answer = { status: 'failure', data: { error_code: err.code, message: err.message } };
    }
    if (verdict === 'drop') return req.socket.destroy();
    res.writeHead(status, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(answer));
  });

  fake.start = async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    // The SDK reads its API address from this variable.
    process.env.X_ZOHO_CATALYST_CONSOLE_URL = `http://127.0.0.1:${server.address().port}`;
  };
  fake.stop = () => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  });
  return fake;
}

// The headers that Catalyst adds to a request before the function sees it.
const CATALYST_HEADERS = {
  'x-zc-projectid': '1',
  'x-zc-project-key': '1',
  'x-zc-environment': 'Development',
  'x-zc-project-domain': 'example.test',
  'x-zc-admin-cred-type': 'token',
  'x-zc-admin-cred-token': 'admin',
  'x-zc-user-type': 'admin',
};

module.exports = { createFakeCatalyst, CATALYST_HEADERS };
