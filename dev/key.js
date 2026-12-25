'use strict';
// npm run key: makes an admin key and the hash of it for catalyst-config.json.
const crypto = require('node:crypto');

const key = crypto.randomBytes(32).toString('base64url');
console.log(`Admin key, keep it in a password manager: ${key}`);
console.log(`ADMIN_KEY_HASH:                           ${crypto.createHash('sha256').update(key).digest('hex')}`);
