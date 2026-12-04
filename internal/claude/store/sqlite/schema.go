package sqlite

// migrations are applied in order; schema_version records the last one.
// Never edit a migration that has shipped; add a new one.
var migrations = []string{
	// 1: initial schema (docs/data-model.md)
	`
CREATE TABLE data_keys (
  id          TEXT PRIMARY KEY,
  scope       TEXT NOT NULL,          -- project id, or 'global' for events without a project
  wrapped     BLOB NOT NULL,
  created_at  INTEGER NOT NULL,
  retired_at  INTEGER
);
CREATE INDEX data_keys_scope ON data_keys(scope, retired_at);

CREATE TABLE projects (
  id           TEXT PRIMARY KEY,
  code         TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  goal_enc     BLOB NOT NULL,
  team         TEXT NOT NULL,
  status       TEXT NOT NULL,
  token_budget INTEGER NOT NULL,
  owner_id     TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);

CREATE TABLE project_folders (
  project_id  TEXT NOT NULL REFERENCES projects(id),
  path        TEXT NOT NULL,
  access      TEXT NOT NULL CHECK (access IN ('ro','rw')),
  is_output   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, path)
);

CREATE TABLE runs (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id),
  started_at  INTEGER NOT NULL,
  ended_at    INTEGER,
  tokens_used INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE agents (
  id           TEXT PRIMARY KEY,
  run_id       TEXT NOT NULL REFERENCES runs(id),
  role         TEXT NOT NULL,
  role_version INTEGER NOT NULL,
  model        TEXT NOT NULL,
  state        TEXT NOT NULL,
  pid          INTEGER,
  tokens_used  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE tasks (
  id           TEXT PRIMARY KEY,
  run_id       TEXT NOT NULL REFERENCES runs(id),
  code         TEXT NOT NULL,
  title        TEXT NOT NULL,
  criteria_enc BLOB,
  assignee     TEXT REFERENCES agents(id),
  status       TEXT NOT NULL,
  lease_owner  TEXT,
  lease_until  INTEGER
);

CREATE TABLE task_deps (
  task_id     TEXT NOT NULL REFERENCES tasks(id),
  depends_on  TEXT NOT NULL REFERENCES tasks(id),
  PRIMARY KEY (task_id, depends_on)
);

CREATE TABLE artifacts (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL REFERENCES runs(id),
  agent_id    TEXT NOT NULL REFERENCES agents(id),
  path        TEXT NOT NULL,
  sha256      TEXT NOT NULL,
  version     INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);

CREATE TABLE gates (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL REFERENCES runs(id),
  task_id     TEXT REFERENCES tasks(id),
  agent_id    TEXT NOT NULL REFERENCES agents(id),
  risk        TEXT NOT NULL,
  tool        TEXT NOT NULL,
  request_enc BLOB NOT NULL,
  decision    TEXT,
  approver_id TEXT,
  created_at  INTEGER NOT NULL,
  decided_at  INTEGER
);

-- Append-only. Messages live here as message.sent events with an encrypted
-- payload; there is no separate plaintext messages table.
CREATE TABLE events (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  id          TEXT NOT NULL UNIQUE,
  run_id      TEXT NOT NULL DEFAULT '',
  type        TEXT NOT NULL,
  actor       TEXT NOT NULL,
  subject     TEXT NOT NULL DEFAULT '',
  meta_json   TEXT NOT NULL,
  key_id      TEXT REFERENCES data_keys(id),
  payload_enc BLOB,
  at          INTEGER NOT NULL
);
CREATE INDEX events_run_seq ON events(run_id, seq);

CREATE TRIGGER events_no_update BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER events_no_delete BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
`,
	// 2: team templates (Role Studio). Plaintext JSON: roles and missions,
	// no secrets. Builtins live in code; a row with a builtin's id is the
	// user's change to it.
	`
CREATE TABLE templates (
  id          TEXT PRIMARY KEY,
  body        TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
);
`,
	// 3: app settings (설정 화면). Plaintext JSON; secrets live in the
	// OS keychain, never here.
	`
CREATE TABLE settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
);
`,
}
