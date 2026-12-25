'use strict';
// Lines for an invoice: one for each day, person and project. No I/O.
const { csvRow } = require('./csv');

// This is the only place that rounds. Each line is rounded by itself.
function rounded(seconds, { minutes, mode }) {
  const step = minutes * 60;
  const steps = mode === 'up' ? Math.ceil(seconds / step) : Math.round(seconds / step);
  return (steps * step) / 3600;
}

const two = (n) => String(n).padStart(2, '0');
const exact = (seconds) => `${Math.floor(seconds / 3600)}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;

function toCsv(lines, project) {
  return `\uFEFF${csvRow(['Date', 'Person', 'Project', 'Time (h:mm:ss)', 'Hours (rounded)', 'Notes'])}${
    lines.map((l) => csvRow([l.day, l.name, project.name, exact(l.seconds), l.hours.toFixed(2), l.notes.join(' | ')])).join('')}`;
}

module.exports = { rounded, exact, toCsv };
