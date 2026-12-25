'use strict';
// ADMIN_KEY=... npm run race -- https://YOUR_APP_DOMAIN/server/time_api
// Checks on your own deployment that a person can have one running timer, that
// start and stop at the same moment leave no overlap, and that a week cannot change
// after its approval. It adds test people and makes them inactive at the end.
const crypto = require('node:crypto');

const ROUNDS = 3;
const TOGETHER = 20;
const base = (process.argv[2] || '').replace(/\/+$/, '');

async function call(path, headers, body) {
  const response = await fetch(`${base}/api/${path}`, {
    method: body ? 'POST' : 'GET', headers: { ...headers, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

// Catalyst can refuse a request with 429 when many run at once. That answer does
// not come from the function, so nothing was changed.
async function patiently(...args) {
  for (let attempt = 1; ; attempt++) {
    const answer = await call(...args);
    if (answer.status < 300) return answer.body;
    if ((answer.status !== 429 && answer.status < 500) || attempt === 6) {
      throw new Error(`${args[0]} answered ${answer.status} ${answer.body.error || ''} ${answer.body.message || ''}`);
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 500));
  }
}

const count = (answers, status) => answers.filter((a) => a.status === status).length;
const summary = (answers) => {
  const throttled = count(answers, 429) + count(answers, 503);
  const other = answers.length - throttled - count(answers, 200) - count(answers, 409);
  return { text: `${count(answers, 200)} worked, ${count(answers, 409)} refused, ${throttled} stopped by a limit (429 or 503), ${other} other`, clear: !other && count(answers, 200) > 0 && count(answers, 409) > 0 };
};

async function main() {
  const admin = { 'x-admin-key': process.env.ADMIN_KEY || '' };
  if (!/^https?:\/\//.test(base) || !process.env.ADMIN_KEY) throw new Error('Usage: ADMIN_KEY=... npm run race -- https://YOUR_APP_DOMAIN/server/time_api');
  const tag = crypto.randomBytes(4).toString('hex');
  const people = [];
  const add = async (id, role) => {
    const { key } = await patiently('admin/people', admin, { id, name: `Race test ${id}`, role, zone: 'UTC' });
    people.push(id);
    return { 'x-access-key': key };
  };
  const problems = [];
  let proven = true;
  try {
    const manager = await add(`race-${tag}-m`, 'manager');
    for (let round = 1; round <= ROUNDS; round++) {
      const id = `race-${tag}-${round}`;
      const person = await add(id, 'member');
      const project = (await patiently('me', person)).team.projects.find((p) => p.active).id;
      const start = () => call('timer/start', person, { project, key: crypto.randomUUID() });

      const starts = await Promise.all(Array.from({ length: TOGETHER }, start));
      const one = summary(starts);
      console.log(`Round ${round}: ${TOGETHER} starts at once: ${one.text}`);
      if (count(starts, 200) > 1) problems.push('more than one timer started');
      proven &&= one.clear;

      const { timer } = await patiently('timer', person);
      const mixed = await Promise.all(Array.from({ length: TOGETHER }, (_, i) => (i % 2 ? call('timer/stop', person, { timer: timer.no }) : start())));
      console.log(`         start and stop at once: ${summary(mixed).text}`);
      const running = (await patiently('timer', person)).timer;
      if (running) await patiently('timer/stop', person, { timer: running.no });
      let sheet = await patiently('week', person);
      const parts = sheet.days.flatMap((d) => d.parts.map((p) => ({ from: `${d.day} ${p.from}`, to: `${d.day} ${p.to}` })));
      if (parts.some((p, i) => i && p.from < parts[i - 1].to)) problems.push('two entries overlap');

      const entry = sheet.days.flatMap((d) => d.parts)[0].entry;
      sheet = await patiently('week/submit', person, { week: sheet.week, revision: sheet.revision });
      // Approve, against take back and change. The changes start at random moments a
      // little later, so that sometimes the approval comes first and sometimes a change.
      const body = { week: sheet.week, revision: sheet.revision };
      const change = (i) => call(`entries/${entry}`, person, { note: `Changed ${i}` });
      const last = await Promise.all(Array.from({ length: TOGETHER }, async (_, i) => {
        if (i % 2) return call(`people/${id}/approve`, manager, body);
        await new Promise((resolve) => setTimeout(resolve, Math.random() * 200));
        const back = await call('week/take-back', person, body);
        return back.status === 200 ? change(i) : back;
      }));
      let after = await patiently('week', person);
      const isChanged = (data) => data.days.some((d) => d.parts.some((p) => p.note.startsWith('Changed')));
      console.log(`         approve against change at once: ${summary(last).text}. The week is ${after.status}`);
      if (last.some((a, i) => i % 2 && a.status === 200) && (after.status !== 'approved' || isChanged(after))) problems.push('an approved week was changed');
      proven &&= !!summary(last).clear;

      // Once it is approved, nothing may work any more.
      if (after.status === 'open') after = await patiently('week/submit', person, { week: after.week, revision: after.revision });
      if (after.status === 'submitted') after = await patiently(`people/${id}/approve`, manager, { week: after.week, revision: after.revision });
      const late = await Promise.all(Array.from({ length: TOGETHER }, (_, i) => (i % 2 ? change(i) : call('week/take-back', person, { week: after.week }))));
      console.log(`         ${TOGETHER} changes after the approval: ${summary(late).text}`);
      if (count(late, 200) || (await patiently('week', person)).revision !== after.revision) problems.push('an approved week was changed');
      proven &&= count(late, 409) > 0;
    }
  } finally {
    for (const id of people) await patiently(`admin/people/${id}`, admin, { active: false }).catch((err) => console.log(`  ${id} is still active: ${err.message}`));
  }
  if (problems.length) console.log(`PROBLEM: ${[...new Set(problems)].join(', ')}`);
  else console.log(proven ? 'OK: one timer for each person, no overlap, no change after an approval' : 'NOT PROVEN: too few clear answers, run it again');
  process.exitCode = proven && !problems.length ? 0 : 1;
}

main().catch((err) => { console.error(err.message); process.exitCode = 1; });
