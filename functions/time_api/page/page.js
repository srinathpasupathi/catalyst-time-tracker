'use strict';
const $ = (id) => document.getElementById(id);

// Everything from the server is added as text, never as HTML.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
const button = (text, onclick, plain) => el('button', { type: 'button', textContent: text, onclick, className: plain ? 'plain' : '' });

function notice(message, isBad = false) {
  $('notice').textContent = message;
  $('notice').classList.toggle('bad', isBad);
  if (message) $('notice').scrollIntoView({ block: 'nearest' });
}

async function request(url, headers, body) {
  let response;
  try {
    response = await fetch(url, {
      method: body ? 'POST' : 'GET', headers: { ...headers, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error('No connection to the server. Please try again.');
  }
  if (!response.ok) {
    // Catalyst can answer 429 before the function runs. That is not our JSON.
    const { error, message, field } = await response.json().catch(() => ({}));
    throw Object.assign(new Error((error && message) || 'The server is busy. Please try again.'), { status: response.status, code: error, field });
  }
  return response;
}

const BASE = location.pathname.replace(/\/+$/, '');
let key = sessionStorage.getItem('time-key');
let me;
let timer;
let sheet; // the week on the screen
let editing; // number of the entry that is being changed
let startKey = crypto.randomUUID();
let entryKey = crypto.randomUUID();

const call = (path, body) => request(`${BASE}/api/${path}`, { 'x-access-key': key }, body);
const api = async (path, body) => (await call(path, body)).json();

const two = (n) => String(n).padStart(2, '0');
// Exact, without rounding. Only the invoice rounds.
const duration = (seconds) => `${Math.floor(seconds / 3600)}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;
const dayName = (day, more = {}) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', day: 'numeric', month: 'short', ...more });
const addDays = (day, count) => new Date(Date.parse(`${day}T00:00:00Z`) + count * 86400000).toISOString().slice(0, 10);
const projectName = (id) => me.team.projects.find((p) => p.id === id)?.name || id;
const clean = (time) => (time.endsWith(':00') ? time.slice(0, 5) : time);

// Runs one action. The buttons are off meanwhile, and the page loads again after a
// 409, because that means that something has changed elsewhere.
async function act(action, done) {
  const buttons = [...document.querySelectorAll('button')].filter((b) => !b.disabled);
  buttons.forEach((b) => { b.disabled = true; });
  try {
    await action();
    if (done) notice(done);
  } catch (err) {
    if (err.status === 409) {
      startKey = crypto.randomUUID();
      entryKey = crypto.randomUUID();
      await refresh().catch(() => {});
    }
    notice(err.message, true);
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
  }
}

// ---- timer ----

function showTimer() {
  $('running').hidden = !timer;
  $('start-form').hidden = Boolean(timer);
  if (!timer) return;
  $('running-text').textContent = `${projectName(timer.project)}${timer.note ? `: ${timer.note}` : ''}, since ${timer.from}`;
  $('elapsed').textContent = duration(Math.max(0, Math.floor((Date.now() - Date.parse(timer.startedAt)) / 1000)));
}
setInterval(() => { if (timer) showTimer(); }, 1000);

$('start-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  act(async () => {
    // The key stays the same until we know the result, so trying again cannot start two.
    await api('timer/start', { ...Object.fromEntries(new FormData(form)), key: startKey });
    startKey = crypto.randomUUID();
    form.elements.note.value = '';
    await refresh();
  }, 'Timer started.');
});
$('stop').addEventListener('click', () => act(async () => {
  await api('timer/stop', { timer: timer.no });
  await refresh();
}, 'Timer stopped. The time is in your week.'));
$('discard').addEventListener('click', () => {
  if (!confirm('Discard this timer? The time is not saved.')) return;
  act(async () => {
    await api('timer/discard', { timer: timer.no });
    await refresh();
  }, 'Timer discarded.');
});

// ---- week ----

function sheetNodes(data, own) {
  const open = data.status === 'open' || data.status === 'sent back';
  const nodes = [el('p', { className: 'top' }, el('strong', { textContent: `Total ${duration(data.seconds)}` }), el('span', { textContent: data.status }))];
  const last = data.history.at(-1);
  if (last) nodes.push(el('p', { className: 'small', textContent: `${last.event} by ${last.by}, ${new Date(last.at).toLocaleString()}${last.reason ? `: ${last.reason}` : ''}` }));
  nodes.push(el('ul', { className: 'list' }, ...data.days.map((day) => {
    const item = el('li', {}, el('p', { className: 'top' },
      el('strong', { textContent: dayName(day.day, { weekday: 'short' }) }), el('span', { className: 'number', textContent: day.seconds ? duration(day.seconds) : '' })));
    if (day.hours !== 24) item.append(el('p', { className: 'small', textContent: `The clocks change on this day. It has ${day.hours} hours.` }));
    for (const part of day.parts) {
      item.append(el('p', { className: 'top' },
        el('span', { textContent: `${clean(part.from)} to ${clean(part.to)}, ${projectName(part.project)}${part.byHand ? ' (by hand)' : ''}` }),
        el('span', { className: 'number', textContent: duration(part.seconds) })));
      if (part.note) item.append(el('p', { className: 'small', textContent: part.note }));
      if (own && open) {
        item.append(el('div', { className: 'row' }, button('Change', () => edit(day.day, part), true), button('Remove', () => {
          if (confirm('Remove this entry?')) act(async () => { await api(`entries/${part.entry}/remove`, {}); await refresh(); }, 'Entry removed.');
        }, true)));
      }
    }
    return item;
  })));
  return nodes;
}

function showSheet() {
  $('week-title').textContent = `Week of ${dayName(sheet.week, { year: 'numeric' })}`;
  $('sheet').replaceChildren(...sheetNodes(sheet, true));
  const actions = [];
  const send = (path, done) => act(async () => { await api(path, { week: sheet.week, revision: sheet.revision }); await refresh(); }, done);
  if (sheet.status === 'submitted') actions.push(button('Take back', () => send('week/take-back', 'You can change this week again.'), true));
  else if (sheet.status !== 'approved') {
    actions.push(button('Submit this week', () => {
      const today = new Date().toLocaleDateString('en-CA', { timeZone: me.zone });
      if (today < addDays(sheet.week, 7) && !confirm('This week is not over. After the approval you cannot add time to it. Submit it now?')) return;
      send('week/submit', 'Week submitted.');
    }));
  }
  $('week-actions').replaceChildren(...actions);
}

async function refresh(week = sheet?.week) {
  const [data, current] = await Promise.all([api(`week${week ? `?week=${week}` : ''}`), api('timer')]);
  sheet = data;
  timer = current.timer;
  showTimer();
  showSheet();
  if (me.isManager) await refreshTeam();
}
const turn = (days) => act(async () => { notice(''); stopEditing(); await refresh(days === undefined ? '' : addDays(sheet.week, days)); });
$('previous').addEventListener('click', () => turn(-7));
$('next').addEventListener('click', () => turn(7));
$('this-week').addEventListener('click', () => turn());

// ---- entries by hand ----

function edit(day, part) {
  editing = part;
  const form = $('entry-form').elements;
  form.project.value = part.project;
  if (!form.project.value) form.project.append(new Option(`${projectName(part.project)} (closed)`, part.project, false, true));
  form.day.value = day;
  form.from.value = part.from.slice(0, 5);
  form.to.value = part.to.slice(0, 5);
  form.note.value = part.note;
  form.day.disabled = form.from.disabled = form.to.disabled = !part.whole;
  $('save-entry').textContent = 'Save changes';
  $('cancel-edit').hidden = false;
  $('hand').open = true;
  $('hand').scrollIntoView();
  editing.before = JSON.stringify([form.day.value, form.from.value, form.to.value]);
  notice(part.whole ? '' : 'This entry goes past midnight. You can change its project and note. To change the time, remove it and add new entries.');
}
function stopEditing() {
  editing = undefined;
  const form = $('entry-form');
  form.reset();
  for (const name of ['day', 'from', 'to']) form.elements[name].disabled = false;
  $('fromPass').hidden = $('toPass').hidden = true;
  $('save-entry').textContent = 'Add';
  $('cancel-edit').hidden = true;
}
$('cancel-edit').addEventListener('click', () => { stopEditing(); notice(''); });

$('entry-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget.elements;
  act(async () => {
    const { project, note, day, from, to, fromPass, toPass } = Object.fromEntries(['project', 'note', 'day', 'from', 'to', 'fromPass', 'toPass'].map((name) => [name, form[name].value]));
    const times = { day, from, to, ...(fromPass && !$('fromPass').hidden && { fromPass }), ...(toPass && !$('toPass').hidden && { toPass }) };
    // The form has no seconds. If the times were not touched, leave them as they are.
    const sameTimes = editing && editing.before === JSON.stringify([day, from, to]);
    try {
      if (editing) await api(`entries/${editing.entry}`, { project, note, ...(!sameTimes && times) });
      else await api('entries', { project, note, ...times, key: entryKey });
    } catch (err) {
      if (err.code === 'time_twice') $(`${err.field}Pass`).hidden = false;
      throw err;
    }
    entryKey = crypto.randomUUID();
    const changed = Boolean(editing);
    stopEditing();
    form.day.value = day;
    await refresh();
    notice(changed ? 'Entry changed.' : 'Entry added.');
  });
});

// ---- for managers ----

async function refreshTeam() {
  const [{ waiting }, { people }] = await Promise.all([api('waiting'), api(`people?week=${sheet.week}`)]);
  $('waiting').replaceChildren(...(waiting.length ? waiting.map((w) => el('li', { className: 'top' },
    el('span', { textContent: `${w.name}, week of ${dayName(w.week)}` }),
    w.canDecide ? button('Look', () => act(() => showOther(w.person, w.week)), true) : el('span', { textContent: 'yours, another manager decides' }))) : [el('li', { textContent: 'Nothing here.' })]));
  $('people').replaceChildren(...people.map((p) => el('li', { className: 'top' }, el('span', { textContent: `${p.name}: ${p.status}` }),
    el('span', { className: 'row' }, el('span', { className: 'number', textContent: duration(p.seconds) }), button('Look', () => act(() => showOther(p.id, sheet.week)), true)))));
}

async function showOther(id, week) {
  const data = await api(`people/${id}/week?week=${week}`);
  const nodes = [el('h2', { textContent: `${data.person.name}, week of ${dayName(week, { year: 'numeric' })}` }),
    el('p', { className: 'small', textContent: `Times are in ${data.person.zone}` }), ...sheetNodes(data, false)];
  if (data.status === 'submitted' && id !== me.id) {
    const reason = el('input', { maxLength: 300, autocomplete: 'off' });
    // The revision says what is on this screen. If the week has changed, nothing is approved.
    const send = (action, done) => act(async () => {
      await api(`people/${id}/${action}`, { week, revision: data.revision, reason: reason.value });
      $('other').hidden = true;
      await refresh();
    }, done);
    nodes.push(el('label', {}, 'Reason (needed to send it back)', reason),
      el('div', { className: 'row' }, button('Approve', () => send('approve', 'Week approved.')), button('Send back', () => send('send-back', 'Week sent back.'), true)));
  }
  nodes.push(button('Close', () => { $('other').hidden = true; }, true));
  $('other').replaceChildren(...nodes);
  $('other').hidden = false;
  $('other').scrollIntoView();
}

$('invoice-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const { project, ...range } = Object.fromEntries(new FormData(event.currentTarget));
  const query = new URLSearchParams(range);
  act(async () => {
    const data = await api(`projects/${project}/invoice?${query}`);
    const { minutes, mode } = data.rounding;
    const nodes = [];
    if (data.notApproved.length) {
      nodes.push(el('div', { className: 'box' }, el('strong', { textContent: 'Not approved, so not in the export:' }),
        ...data.notApproved.map((m) => el('p', { textContent: `${m.name}, week of ${dayName(m.week)}: ${duration(m.seconds)} (${m.status})` }))));
    }
    nodes.push(el('p', {}, el('strong', { textContent: `${data.hours.toFixed(2)} hours` }), ` rounded, ${duration(data.seconds)} exact`),
      el('p', { className: 'small', textContent: `Each line is one person on one day, rounded ${mode === 'up' ? 'up' : 'to the nearest'} ${minutes} minutes. The total is the sum of the rounded lines.` }),
      el('ul', { className: 'list' }, ...data.lines.map((l) => el('li', { className: 'top' }, el('span', { textContent: `${dayName(l.day)}, ${l.name}` }), el('span', { className: 'number', textContent: `${l.hours.toFixed(2)} (${duration(l.seconds)})` })))),
      button('Download CSV', () => act(async () => {
        const response = await call(`projects/${project}/csv?${query}`);
        const link = el('a', { href: URL.createObjectURL(await response.blob()), download: `${project}-${range.from}-to-${range.to}.csv` });
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      })));
    $('invoice').replaceChildren(...nodes);
  });
});

// ---- access key ----

$('forget').addEventListener('click', () => {
  sessionStorage.removeItem('time-key');
  location.reload();
});
$('key-form').addEventListener('submit', (event) => {
  event.preventDefault();
  key = new FormData(event.currentTarget).get('key').trim();
  open();
});

async function open() {
  notice('');
  try {
    // A key with other characters in it cannot be a header, and is wrong anyway.
    if (key && !/^[\w-]+$/.test(key)) throw Object.assign(new Error('Wrong or missing access key'), { status: 401 });
    if (key) me = await api('me');
  } catch (err) {
    if (err.status === 401) sessionStorage.removeItem('time-key');
    $('key-form').hidden = false;
    notice(err.message, true);
    return;
  }
  $('key-form').hidden = Boolean(key);
  if (!key) return;
  sessionStorage.setItem('time-key', key);
  $('title').textContent = `${me.team.name}: time`;
  $('name').textContent = `${me.name} (${me.zone})`;
  const options = (projects) => projects.map((p) => new Option(p.active ? p.name : `${p.name} (closed)`, p.id));
  document.querySelectorAll('.projects').forEach((select) => select.replaceChildren(...options(me.team.projects.filter((p) => p.active))));
  $('invoice-project').replaceChildren(...options(me.team.projects));
  $('who').hidden = false;
  $('app').hidden = false;
  $('manager').hidden = !me.isManager;
  await refresh().catch((err) => notice(err.message, true));
}
open();
// Another tab can have started or stopped the timer.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && me && !editing) refresh().catch(() => {});
});
