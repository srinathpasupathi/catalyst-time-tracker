'use strict';
// The tables from the README.
const TABLES = {
  TimePeople: {
    person_id: { unique: true, max: 30 }, person_name: { max: 100 }, person_role: { max: 10 }, time_zone: { max: 50 }, key_hash: { unique: true, max: 64 }, person_state: { max: 10 },
  },
  TimeLedger: {
    entry_key: { unique: true, max: 50 }, person_id: { max: 30 }, entry_no: { int: true }, row_token: { max: 36 }, event_kind: { max: 12 },
    first_week: { max: 10 }, last_week: { max: 10 }, target_no: { int: true }, project_id: { max: 30 }, start_ms: { int: true }, end_ms: { int: true },
    note_text: { max: 300 }, client_key: { max: 36 }, actor_id: { max: 30 }, created_ms: { int: true },
  },
};

module.exports = { TABLES };
