'use strict';
// Who is calling, and the list of people. To use a real sign-in, replace
// identify() and keep the rest: everything else only needs { id, name, zone, isManager }.
const crypto = require('node:crypto');
const { AppError, bad } = require('./errors');
const { parseText, parsePersonId } = require('./time');
const { isZone } = require('./zone');

const ROLES = ['member', 'manager'];
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const sameHash = (a, b) => crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

function assertAdmin(req, adminKeyHash) {
  if (!/^[0-9a-f]{64}$/.test(adminKeyHash || '')) {
    throw new AppError(503, 'not_configured', 'ADMIN_KEY_HASH is not set, so the admin routes are closed');
  }
  if (!sameHash(sha256(String(req.headers['x-admin-key'] || '')), adminKeyHash)) {
    throw new AppError(401, 'unauthorized', 'Wrong or missing admin key');
  }
}

async function identify(req, store) {
  const key = String(req.headers['x-access-key'] || '');
  const hash = sha256(key);
  const person = /^time_[A-Za-z0-9_-]{43}$/.test(key) ? await store.findPersonByKeyHash(hash) : undefined;
  if (!person || person.keyHash !== hash || !person.active) throw new AppError(401, 'unauthorized', 'Wrong or missing access key');
  return { id: person.id, name: person.name, zone: person.zone, isManager: person.role === 'manager' };
}

// 32 random bytes cannot be guessed, so a plain hash is enough and no slow
// password hash is needed. Only the hash is stored.
const newKey = () => `time_${crypto.randomBytes(32).toString('base64url')}`;

function parseRole(role) {
  if (!ROLES.includes(role)) throw bad('role must be "member" or "manager"');
  return role;
}
function parseZone(zone) {
  if (!isZone(zone)) throw bad('zone must be an IANA time zone such as "Europe/London"');
  return zone;
}
const present = ({ id, name, role, zone, active }) => ({ id, name, role, zone, active });

function createPeople(store) {
  return {
    list: async () => ({ people: (await store.listPeople()).map(present) }),

    async add(body) {
      const key = newKey();
      const person = {
        id: parsePersonId(body.id), name: parseText(body.name, 'name', 1, 100), role: parseRole(body.role),
        zone: parseZone(body.zone), keyHash: sha256(key), active: true,
      };
      await store.assertUniqueColumns();
      try {
        await store.insertPerson(person);
      } catch (err) {
        // The SDK repeats an insert after a connection error, so look whose row it is.
        const existing = await store.findPerson(person.id);
        if (!existing) throw err;
        if (existing.keyHash !== person.keyHash) throw new AppError(409, 'id_used', 'There is already a person with this id');
      }
      return { ...present(person), key };
    },

    // The time zone is fixed. Days and weeks of saved entries depend on it.
    async change(rawId, body) {
      const known = ['name', 'role', 'active', 'newKey'];
      if (!Object.keys(body).length || !Object.keys(body).every((k) => known.includes(k))) throw bad(`Send one or more of: ${known.join(', ')}`);
      for (const flag of ['active', 'newKey']) if (flag in body && typeof body[flag] !== 'boolean') throw bad(`${flag} must be true or false`);
      const patch = {
        ...('name' in body && { name: parseText(body.name, 'name', 1, 100) }),
        ...('role' in body && { role: parseRole(body.role) }),
        ...('active' in body && { active: body.active }),
      };
      const person = await store.findPerson(parsePersonId(rawId));
      if (!person) throw new AppError(404, 'not_found', 'No such person');
      const key = body.newKey ? newKey() : undefined;
      if (key) patch.keyHash = sha256(key);
      if (Object.keys(patch).length) await store.updatePerson(person.rowId, patch);
      return { ...present({ ...person, ...patch }), ...(key && { key }) };
    },
  };
}

module.exports = { assertAdmin, identify, createPeople, sha256 };
