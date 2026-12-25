'use strict';
// Checks team.json when the function starts.

// Only steps that are exact with two decimals of an hour, such as 15 minutes = 0.25.
const STEPS = [3, 6, 12, 15, 30, 60];

function readTeam({ name, rounding, projects }) {
  const wrong = (text) => new Error(`team.json: ${text}`);
  if (typeof name !== 'string' || !name) throw wrong('name is missing');
  if (!STEPS.includes(rounding?.minutes)) throw wrong(`rounding.minutes must be one of ${STEPS.join(', ')}`);
  if (!['nearest', 'up'].includes(rounding.mode)) throw wrong('rounding.mode must be "nearest" or "up"');
  if (!Array.isArray(projects) || !projects.length) throw wrong('projects is empty');
  for (const project of projects) {
    if (!/^[a-z][a-z0-9-]{1,29}$/.test(project.id)) throw wrong('a project id needs 2 to 30 lower-case letters, digits or hyphens');
    if (typeof project.name !== 'string' || !project.name || typeof project.active !== 'boolean') throw wrong(`project ${project.id} needs a name and "active"`);
  }
  if (new Set(projects.map((p) => p.id)).size !== projects.length) throw wrong('two projects have the same id');
  return { name, rounding, projects };
}

module.exports = { readTeam };
