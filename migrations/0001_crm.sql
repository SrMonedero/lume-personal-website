-- Personal CRM (admin.quique.info). Applied with:
--   npx wrangler d1 migrations apply quique-crm --remote

CREATE TABLE contacts (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  email       TEXT,
  phone       TEXT,
  company     TEXT,
  role        TEXT,
  url         TEXT,
  tags        TEXT,            -- comma separated
  notes       TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE projects (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'active'
              CHECK (status IN ('idea', 'active', 'paused', 'done')),
  client      TEXT,
  url         TEXT,
  description TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE project_contacts (
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  contact_id  INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  role        TEXT,
  PRIMARY KEY (project_id, contact_id)
);

-- Calls, meetings, emails and free notes, linked to a contact, a project or both.
CREATE TABLE interactions (
  id          INTEGER PRIMARY KEY,
  contact_id  INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
  project_id  INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL DEFAULT 'note'
              CHECK (kind IN ('note', 'call', 'meeting', 'email', 'message')),
  happened_at TEXT NOT NULL,   -- YYYY-MM-DD
  body        TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  CHECK (contact_id IS NOT NULL OR project_id IS NOT NULL)
);

-- Things to do on a date ("write to X on the 15th").
CREATE TABLE followups (
  id          INTEGER PRIMARY KEY,
  contact_id  INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
  project_id  INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  due_date    TEXT NOT NULL,   -- YYYY-MM-DD
  done_at     TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX interactions_contact ON interactions (contact_id, happened_at DESC);
CREATE INDEX interactions_project ON interactions (project_id, happened_at DESC);
CREATE INDEX followups_open ON followups (done_at, due_date);
CREATE INDEX followups_contact ON followups (contact_id);
CREATE INDEX followups_project ON followups (project_id);
CREATE INDEX project_contacts_contact ON project_contacts (contact_id);
