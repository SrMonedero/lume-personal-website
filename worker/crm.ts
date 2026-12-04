// Personal CRM API, served under /api/crm on admin.quique.info (behind Cloudflare Access,
// see index.ts). Data lives in the D1 database `quique-crm` (schema in migrations/).
//
//   GET    /api/crm/contacts?q=          list (search by name, company, email, tags)
//   POST   /api/crm/contacts             create
//   GET    /api/crm/contacts/:id         contact + projects + interactions + follow-ups
//   PATCH  /api/crm/contacts/:id         update
//   DELETE /api/crm/contacts/:id         delete (cascades)
//   ...the same five for /api/crm/projects
//   PUT    /api/crm/projects/:id/contacts/:contactId   link a contact ({ role })
//   DELETE /api/crm/projects/:id/contacts/:contactId   unlink
//   POST   /api/crm/interactions         create ({ contact_id?, project_id?, kind, happened_at, body })
//   DELETE /api/crm/interactions/:id
//   GET    /api/crm/followups?open=1     list with contact/project names
//   POST   /api/crm/followups            create ({ contact_id?, project_id?, title, due_date })
//   PATCH  /api/crm/followups/:id        update ({ title?, due_date?, done? })
//   DELETE /api/crm/followups/:id

export interface CrmEnv {
  DB: D1Database;
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

type Row = Record<string, unknown>;

const CONTACT_FIELDS = ["name", "email", "phone", "company", "role", "url", "tags", "notes"];
const PROJECT_FIELDS = ["name", "status", "client", "url", "description"];
const PROJECT_STATUSES = ["idea", "active", "paused", "done"];
const INTERACTION_KINDS = ["note", "call", "meeting", "email", "message"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function crmResponse(request: Request, env: CrmEnv, path: string): Promise<Response> {
  try {
    if (!env.DB) throw new HttpError(503, "CRM database not configured");
    if (request.method !== "GET" && request.method !== "HEAD") checkSameOrigin(request);
    const body = ["POST", "PATCH", "PUT"].includes(request.method) ? await readJson(request) : {};
    const url = new URL(request.url);
    const parts = path.split("/").filter(Boolean); // e.g. ["contacts", "3"]
    const [resource, rawId, sub, rawSubId] = parts;
    const id = rawId === undefined ? undefined : toId(rawId);
    const m = request.method;

    switch (resource) {
      case "contacts":
        if (parts.length === 1 && m === "GET") return json(await listContacts(env.DB, url.searchParams.get("q")));
        if (parts.length === 1 && m === "POST") return json(await createRow(env.DB, "contacts", CONTACT_FIELDS, cleanContact(body, true)), 201);
        if (parts.length === 2 && m === "GET") return json(await getContact(env.DB, id!));
        if (parts.length === 2 && m === "PATCH") return json(await updateRow(env.DB, "contacts", id!, cleanContact(body, false)));
        if (parts.length === 2 && m === "DELETE") return json(await deleteRow(env.DB, "contacts", id!));
        break;
      case "projects":
        if (parts.length === 1 && m === "GET") return json(await listProjects(env.DB, url.searchParams.get("q")));
        if (parts.length === 1 && m === "POST") return json(await createRow(env.DB, "projects", PROJECT_FIELDS, cleanProject(body, true)), 201);
        if (parts.length === 2 && m === "GET") return json(await getProject(env.DB, id!));
        if (parts.length === 2 && m === "PATCH") return json(await updateRow(env.DB, "projects", id!, cleanProject(body, false)));
        if (parts.length === 2 && m === "DELETE") return json(await deleteRow(env.DB, "projects", id!));
        if (parts.length === 4 && sub === "contacts") {
          const contactId = toId(rawSubId);
          if (m === "PUT") return json(await linkContact(env.DB, id!, contactId, optText(body.role)));
          if (m === "DELETE") return json(await unlinkContact(env.DB, id!, contactId));
        }
        break;
      case "interactions":
        if (parts.length === 1 && m === "POST") return json(await createInteraction(env.DB, body), 201);
        if (parts.length === 2 && m === "DELETE") return json(await deleteRow(env.DB, "interactions", id!));
        break;
      case "followups":
        if (parts.length === 1 && m === "GET") return json(await listFollowups(env.DB, url.searchParams.get("open") === "1"));
        if (parts.length === 1 && m === "POST") return json(await createFollowup(env.DB, body), 201);
        if (parts.length === 2 && m === "PATCH") return json(await updateFollowup(env.DB, id!, body));
        if (parts.length === 2 && m === "DELETE") return json(await deleteRow(env.DB, "followups", id!));
        break;
    }
    throw new HttpError(404, "Not found");
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    const message = String((err as Error)?.message ?? err);
    if (message.includes("FOREIGN KEY")) return json({ error: "Linked contact or project does not exist" }, 400);
    console.error("CRM error", err);
    return json({ error: "Internal error" }, 500);
  }
}

// --- Contacts ------------------------------------------------------------------------------

async function listContacts(db: D1Database, q: string | null) {
  const like = q ? `%${q.trim()}%` : null;
  const { results } = await db.prepare(
    `SELECT c.id, c.name, c.company, c.role, c.email, c.phone, c.tags, c.updated_at,
            (SELECT MAX(happened_at) FROM interactions i WHERE i.contact_id = c.id) AS last_interaction,
            (SELECT MIN(due_date) FROM followups f WHERE f.contact_id = c.id AND f.done_at IS NULL) AS next_followup
       FROM contacts c
      WHERE ?1 IS NULL OR c.name LIKE ?1 OR c.company LIKE ?1 OR c.email LIKE ?1 OR c.tags LIKE ?1
      ORDER BY c.name COLLATE NOCASE`,
  ).bind(like).all();
  return results;
}

async function getContact(db: D1Database, id: number) {
  const [contact, projects, interactions, followups] = await db.batch([
    db.prepare(`SELECT * FROM contacts WHERE id = ?`).bind(id),
    db.prepare(
      `SELECT p.id, p.name, p.status, pc.role FROM project_contacts pc
         JOIN projects p ON p.id = pc.project_id
        WHERE pc.contact_id = ? ORDER BY p.name COLLATE NOCASE`,
    ).bind(id),
    db.prepare(
      `SELECT i.*, p.name AS project_name FROM interactions i
         LEFT JOIN projects p ON p.id = i.project_id
        WHERE i.contact_id = ? ORDER BY i.happened_at DESC, i.id DESC`,
    ).bind(id),
    db.prepare(
      `SELECT f.*, p.name AS project_name FROM followups f
         LEFT JOIN projects p ON p.id = f.project_id
        WHERE f.contact_id = ? ORDER BY f.done_at IS NOT NULL, f.due_date`,
    ).bind(id),
  ]);
  const row = contact.results[0];
  if (!row) throw new HttpError(404, "Contact not found");
  return { ...row, projects: projects.results, interactions: interactions.results, followups: followups.results };
}

function cleanContact(body: Row, creating: boolean): Row {
  const out = pickText(body, CONTACT_FIELDS);
  if (creating || "name" in out) requireText(out, "name");
  if (typeof out.tags === "string") {
    out.tags = out.tags.split(",").map((t) => t.trim()).filter(Boolean).join(", ") || null;
  }
  return out;
}

// --- Projects ------------------------------------------------------------------------------

async function listProjects(db: D1Database, q: string | null) {
  const like = q ? `%${q.trim()}%` : null;
  const { results } = await db.prepare(
    `SELECT p.id, p.name, p.status, p.client, p.url, p.updated_at,
            (SELECT COUNT(*) FROM project_contacts pc WHERE pc.project_id = p.id) AS contacts,
            (SELECT MAX(happened_at) FROM interactions i WHERE i.project_id = p.id) AS last_interaction,
            (SELECT MIN(due_date) FROM followups f WHERE f.project_id = p.id AND f.done_at IS NULL) AS next_followup
       FROM projects p
      WHERE ?1 IS NULL OR p.name LIKE ?1 OR p.client LIKE ?1
      ORDER BY CASE p.status WHEN 'active' THEN 0 WHEN 'idea' THEN 1 WHEN 'paused' THEN 2 ELSE 3 END,
               p.name COLLATE NOCASE`,
  ).bind(like).all();
  return results;
}

async function getProject(db: D1Database, id: number) {
  const [project, contacts, interactions, followups] = await db.batch([
    db.prepare(`SELECT * FROM projects WHERE id = ?`).bind(id),
    db.prepare(
      `SELECT c.id, c.name, c.company, pc.role FROM project_contacts pc
         JOIN contacts c ON c.id = pc.contact_id
        WHERE pc.project_id = ? ORDER BY c.name COLLATE NOCASE`,
    ).bind(id),
    db.prepare(
      `SELECT i.*, c.name AS contact_name FROM interactions i
         LEFT JOIN contacts c ON c.id = i.contact_id
        WHERE i.project_id = ? ORDER BY i.happened_at DESC, i.id DESC`,
    ).bind(id),
    db.prepare(
      `SELECT f.*, c.name AS contact_name FROM followups f
         LEFT JOIN contacts c ON c.id = f.contact_id
        WHERE f.project_id = ? ORDER BY f.done_at IS NOT NULL, f.due_date`,
    ).bind(id),
  ]);
  const row = project.results[0];
  if (!row) throw new HttpError(404, "Project not found");
  return { ...row, contacts: contacts.results, interactions: interactions.results, followups: followups.results };
}

function cleanProject(body: Row, creating: boolean): Row {
  const out = pickText(body, PROJECT_FIELDS);
  if (creating || "name" in out) requireText(out, "name");
  if (out.status == null) delete out.status;
  else if (!PROJECT_STATUSES.includes(String(out.status))) throw new HttpError(400, "Invalid status");
  return out;
}

async function linkContact(db: D1Database, projectId: number, contactId: number, role: string | null) {
  await db.prepare(
    `INSERT INTO project_contacts (project_id, contact_id, role) VALUES (?, ?, ?)
     ON CONFLICT (project_id, contact_id) DO UPDATE SET role = excluded.role`,
  ).bind(projectId, contactId, role).run();
  return { ok: true };
}

async function unlinkContact(db: D1Database, projectId: number, contactId: number) {
  await db.prepare(`DELETE FROM project_contacts WHERE project_id = ? AND contact_id = ?`)
    .bind(projectId, contactId).run();
  return { ok: true };
}

// --- Interactions & follow-ups ---------------------------------------------------------------

async function createInteraction(db: D1Database, body: Row) {
  const { contact_id, project_id } = links(body);
  const kind = optText(body.kind) ?? "note";
  if (!INTERACTION_KINDS.includes(kind)) throw new HttpError(400, "Invalid kind");
  const happened_at = optText(body.happened_at) ?? today();
  if (!DATE_RE.test(happened_at)) throw new HttpError(400, "happened_at must be YYYY-MM-DD");
  const text = optText(body.body);
  if (!text) throw new HttpError(400, "body is required");
  return await db.prepare(
    `INSERT INTO interactions (contact_id, project_id, kind, happened_at, body)
     VALUES (?, ?, ?, ?, ?) RETURNING *`,
  ).bind(contact_id, project_id, kind, happened_at, text).first();
}

async function listFollowups(db: D1Database, openOnly: boolean) {
  const { results } = await db.prepare(
    `SELECT f.*, c.name AS contact_name, p.name AS project_name FROM followups f
       LEFT JOIN contacts c ON c.id = f.contact_id
       LEFT JOIN projects p ON p.id = f.project_id
      WHERE ?1 = 0 OR f.done_at IS NULL
      ORDER BY f.done_at IS NOT NULL, f.due_date, f.id`,
  ).bind(openOnly ? 1 : 0).all();
  return results;
}

async function createFollowup(db: D1Database, body: Row) {
  const { contact_id, project_id } = links(body, true);
  const title = optText(body.title);
  if (!title) throw new HttpError(400, "title is required");
  const due_date = optText(body.due_date);
  if (!due_date || !DATE_RE.test(due_date)) throw new HttpError(400, "due_date must be YYYY-MM-DD");
  return await db.prepare(
    `INSERT INTO followups (contact_id, project_id, title, due_date) VALUES (?, ?, ?, ?) RETURNING *`,
  ).bind(contact_id, project_id, title, due_date).first();
}

async function updateFollowup(db: D1Database, id: number, body: Row) {
  const sets: string[] = [];
  const values: unknown[] = [];
  if ("title" in body) {
    const title = optText(body.title);
    if (!title) throw new HttpError(400, "title is required");
    sets.push("title = ?");
    values.push(title);
  }
  if ("due_date" in body) {
    const due = optText(body.due_date);
    if (!due || !DATE_RE.test(due)) throw new HttpError(400, "due_date must be YYYY-MM-DD");
    sets.push("due_date = ?");
    values.push(due);
  }
  if ("done" in body) {
    sets.push(body.done ? "done_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')" : "done_at = NULL");
  }
  if (!sets.length) throw new HttpError(400, "Nothing to update");
  const row = await db.prepare(`UPDATE followups SET ${sets.join(", ")} WHERE id = ? RETURNING *`)
    .bind(...values, id).first();
  if (!row) throw new HttpError(404, "Follow-up not found");
  return row;
}

// --- Generic helpers -------------------------------------------------------------------------

async function createRow(db: D1Database, table: string, allowed: string[], data: Row) {
  const cols = allowed.filter((f) => f in data);
  const row = await db.prepare(
    `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")}) RETURNING *`,
  ).bind(...cols.map((c) => data[c])).first();
  return row;
}

async function updateRow(db: D1Database, table: string, id: number, data: Row) {
  const cols = Object.keys(data);
  if (!cols.length) throw new HttpError(400, "Nothing to update");
  const row = await db.prepare(
    `UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(", ")},
            updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
      WHERE id = ? RETURNING *`,
  ).bind(...cols.map((c) => data[c]), id).first();
  if (!row) throw new HttpError(404, "Not found");
  return row;
}

async function deleteRow(db: D1Database, table: string, id: number) {
  const res = await db.prepare(`DELETE FROM ${table} WHERE id = ?`).bind(id).run();
  if (!res.meta.changes) throw new HttpError(404, "Not found");
  return { ok: true };
}

/** Only the allowed fields; strings are trimmed and empty strings become NULL. */
function pickText(body: Row, allowed: string[]): Row {
  const out: Row = {};
  for (const field of allowed) {
    if (!(field in body)) continue;
    const value = body[field];
    if (value != null && typeof value !== "string") throw new HttpError(400, `${field} must be text`);
    out[field] = optText(value);
  }
  return out;
}

function requireText(row: Row, field: string) {
  if (!row[field]) throw new HttpError(400, `${field} is required`);
}

function optText(value: unknown): string | null {
  if (value == null) return null;
  const s = String(value).trim();
  return s ? s.slice(0, 20000) : null;
}

function links(body: Row, allowNone = false) {
  const contact_id = body.contact_id == null || body.contact_id === "" ? null : toId(String(body.contact_id));
  const project_id = body.project_id == null || body.project_id === "" ? null : toId(String(body.project_id));
  if (!allowNone && contact_id === null && project_id === null) {
    throw new HttpError(400, "contact_id or project_id is required");
  }
  return { contact_id, project_id };
}

function toId(raw: string | undefined): number {
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) throw new HttpError(404, "Not found");
  return n;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Writes must come from the admin page itself (defence against cross-site requests). */
function checkSameOrigin(request: Request) {
  const origin = request.headers.get("Origin");
  const expected = new URL(request.url).origin;
  if (origin !== expected) throw new HttpError(403, "Bad origin");
}

async function readJson(request: Request): Promise<Row> {
  if (!request.headers.get("Content-Type")?.includes("application/json")) {
    throw new HttpError(415, "Expected JSON");
  }
  try {
    const data = await request.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    return data as Row;
  } catch {
    throw new HttpError(400, "Invalid JSON");
  }
}

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}
