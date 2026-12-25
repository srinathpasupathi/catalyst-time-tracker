'use strict';
const { AppError, bad } = require('./errors');
const { createTime } = require('./time');
const { assertAdmin, identify, createPeople } = require('./people');
const { page, PAGE_HEADERS } = require('./page');

const MAX_BODY_BYTES = 8 * 1024;
const SIMPLE = new Map([['timer/start', 'start'], ['timer/stop', 'stop'], ['timer/discard', 'discard'], ['week/submit', 'submit'], ['week/take-back', 'takeBack']]);

function createHandler({ getStore, team, adminKeyHash, now, log = console }) {
  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://local');
      const parts = url.pathname.split('/').filter(Boolean);
      const query = Object.fromEntries(url.searchParams);

      if (!parts.length && req.method === 'GET') {
        res.writeHead(200, PAGE_HEADERS);
        return res.end(page);
      }
      if (parts[0] !== 'api') throw noRoute();
      if (parts[1] === 'admin') {
        assertAdmin(req, adminKeyHash);
        return await admin(req, res, parts.slice(2));
      }

      // Every route below acts for the person that the key belongs to. A member has
      // no way to name another person.
      const store = await getStore(req);
      const person = await identify(req, store);
      const time = createTime({ store, team, now });
      const route = `${req.method} ${parts.slice(1).join('/')}`;
      const [, , id, action] = parts;

      if (route === 'GET me') return send(res, 200, { ...person, team, ...(await time.timer(person)) });
      if (route === 'GET timer') return send(res, 200, await time.timer(person));
      if (route === 'GET week') return send(res, 200, await time.sheet(person, query));
      if (route === 'GET waiting') return send(res, 200, await time.waiting(person));
      if (route === 'GET people') return send(res, 200, await time.overview(person, query));
      if (req.method === 'GET' && parts.length === 4) {
        if (parts[1] === 'people' && action === 'week') return send(res, 200, await time.sheetOf(person, id, query));
        if (parts[1] === 'projects' && action === 'invoice') return send(res, 200, await time.invoice(person, id, query));
        if (parts[1] === 'projects' && action === 'csv') {
          const { name, text } = await time.csv(person, id, query);
          res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"` });
          return res.end(text);
        }
      }
      if (req.method !== 'POST') throw noRoute();

      const simple = SIMPLE.get(parts.slice(1).join('/'));
      if (simple) return send(res, 200, await time[simple](person, await readJson(req)));
      if (parts[1] === 'entries') {
        if (parts.length === 2) return send(res, 200, await time.add(person, await readJson(req)));
        const no = /^[1-9]\d{0,8}$/.test(id) ? Number(id) : undefined;
        if (no && parts.length === 3) return send(res, 200, await time.edit(person, no, await readJson(req)));
        if (no && parts.length === 4 && action === 'remove') {
          await readJson(req);
          return send(res, 200, await time.remove(person, no));
        }
      }
      if (parts[1] === 'people' && parts.length === 4 && ['approve', 'send-back'].includes(action)) {
        return send(res, 200, await time.decide(person, id, action, await readJson(req)));
      }
      throw noRoute();
    } catch (err) {
      if (err instanceof AppError) return send(res, err.status, { error: err.code, message: err.message, ...err.more });
      // Chosen fields only: an SDK error can hold the request headers. Never send this to the caller.
      log.error(`time_api failed: ${err?.statusCode || ''} ${err?.code || ''} ${err?.message}`);
      if (err?.statusCode === 429) {
        res.setHeader('Retry-After', '2');
        return send(res, 503, { error: 'busy', message: 'Too many requests at the moment. It is safe to try again.' });
      }
      return send(res, 500, { error: 'server_error', message: 'Something went wrong. It is safe to try again.' });
    }
  };

  async function admin(req, res, parts) {
    if (parts[0] !== 'people' || parts.length > 2) throw noRoute();
    const people = createPeople(await getStore(req));
    if (req.method === 'GET' && parts.length === 1) return send(res, 200, await people.list());
    if (req.method !== 'POST') throw noRoute();
    if (parts.length === 1) return send(res, 201, await people.add(await readJson(req)));
    return send(res, 200, await people.change(parts[1], await readJson(req)));
  }
}

const noRoute = () => new AppError(404, 'not_found', 'No such route');

async function readJson(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
    throw new AppError(415, 'not_json', 'Send Content-Type: application/json');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw new AppError(413, 'too_large', 'Body is too large');
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw bad('Body is not valid JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Body must be a JSON object');
  return body;
}

const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
function send(res, status, body) {
  res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

module.exports = { createHandler };
