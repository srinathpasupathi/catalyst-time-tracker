'use strict';
const { createHandler } = require('./lib/app');
const { readTeam } = require('./lib/team');
const { getStore } = require('./lib/store');

module.exports = createHandler({ getStore, team: readTeam(require('./team.json')), adminKeyHash: process.env.ADMIN_KEY_HASH });
