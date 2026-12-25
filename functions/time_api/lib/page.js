'use strict';
// Puts page/ together into one HTML answer, so the function needs no web client
// and the browser runs only this script (by its hash) and nothing else.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', 'page', name), 'utf8');
const style = read('style.css');
const script = read('page.js');
const hash = (text) => `'sha256-${crypto.createHash('sha256').update(text).digest('base64')}'`;

const page = read('page.html').replace('/*style*/', () => style).replace('/*script*/', () => script);
const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': `default-src 'none'; script-src ${hash(script)}; style-src ${hash(style)}; connect-src 'self'; `
    + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

module.exports = { page, PAGE_HEADERS };
