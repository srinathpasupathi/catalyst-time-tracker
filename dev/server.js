'use strict';
// npm run dev: the function on this computer with a fake Catalyst behind it.
// Data is in memory, so it only listens on 127.0.0.1 and must never be deployed.
const http = require('node:http');
const crypto = require('node:crypto');
const { createFakeCatalyst, CATALYST_HEADERS } = require('./fake-catalyst');
const { TABLES } = require('./fixtures');

const PORT = Number(process.env.PORT || 3000);
const BASE = '/server/time_api';

async function main() {
  const fake = createFakeCatalyst({ tables: TABLES });
  await fake.start();
  const adminKey = crypto.randomBytes(32).toString('base64url');
  process.env.ADMIN_KEY_HASH = crypto.createHash('sha256').update(adminKey).digest('hex');
  const api = require('../functions/time_api');

  const server = http.createServer((req, res) => {
    if (!req.url.startsWith(BASE)) return res.writeHead(302, { Location: `${BASE}/` }).end();
    req.url = req.url.slice(BASE.length).replace(/^(?!\/)/, '/');
    Object.assign(req.headers, CATALYST_HEADERS);
    return api(req, res);
  });
  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}${BASE}`;
  console.log(`${url}/\nAdmin key: ${adminKey}`);
  for (const [id, name, role] of [['emma', 'Emma Example', 'member'], ['tom', 'Tom Example', 'member'], ['mia', 'Mia Example', 'manager'], ['max', 'Max Example', 'manager']]) {
    const response = await fetch(`${url}/api/admin/people`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-key': adminKey }, body: JSON.stringify({ id, name, role, zone: 'Europe/London' }),
    });
    console.log(`${name} (${role}): ${(await response.json()).key}`);
  }
}

main();
