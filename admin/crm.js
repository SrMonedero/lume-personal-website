// Personal CRM front end for admin.quique.info. Talks to /api/crm (worker/crm.ts).
// Everything is rendered with textContent (never innerHTML) so stored text can't inject markup.

const KINDS = { note: "Note", call: "Call", meeting: "Meeting", email: "Email", message: "Message" };
const STATUSES = { active: "Active", idea: "Idea", paused: "Paused", done: "Done" };

// --- Helpers ---------------------------------------------------------------------------------

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch("/api/crm" + path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "class") node.className = value;
    else if (value === true) node.setAttribute(key, "");
    else node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : String(child));
  }
  return node;
}

/** Like replaceChildren, but skips null/false (optional blocks) and flattens arrays. */
function render(root, ...children) {
  root.replaceChildren(...children.flat().filter((c) => c != null && c !== false));
}

function today() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function addDays(date, days) {
  const d = new Date(date + "T12:00:00");
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function fmtDate(iso) {
  if (!iso) return "";
  const date = iso.slice(0, 10);
  const t = today();
  if (date === t) return "today";
  if (date === addDays(t, -1)) return "yesterday";
  if (date === addDays(t, 1)) return "tomorrow";
  return new Date(date + "T12:00:00").toLocaleDateString("es-ES", {
    day: "numeric", month: "short", year: date.slice(0, 4) === t.slice(0, 4) ? undefined : "numeric",
  });
}

function formData(form) {
  return Object.fromEntries(new FormData(form).entries());
}

function idParam() {
  return new URLSearchParams(location.search).get("id");
}

function flash(message) {
  const box = document.getElementById("flash");
  if (!box) return alert(message);
  box.textContent = message;
  box.hidden = false;
  clearTimeout(flash.timer);
  flash.timer = setTimeout(() => (box.hidden = true), 5000);
}

/** Runs an async action, showing any error instead of failing silently. */
function guard(fn) {
  return async (event) => {
    event?.preventDefault?.();
    const button = event?.submitter || (event?.currentTarget instanceof HTMLButtonElement ? event.currentTarget : null);
    if (button) button.disabled = true;
    try {
      await fn(event);
    } catch (err) {
      flash(err.message);
    } finally {
      if (button) button.disabled = false;
    }
  };
}

function field(label, name, value, { type = "text", required, options, rows } = {}) {
  let input;
  if (options) {
    input = el("select", { name }, Object.entries(options).map(([v, text]) =>
      el("option", { value: v, selected: v === value }, text)));
  } else if (rows) {
    input = el("textarea", { name, rows, required }, value ?? "");
  } else {
    input = el("input", { name, type, value: value ?? "", required });
  }
  return el("label", { class: "field" }, el("span", {}, label), input);
}

function linkTo(kind, row, text = row.name) {
  return el("a", { href: `/${kind}/?id=${row.id}` }, text);
}

function empty(text) {
  return el("li", { class: "muted" }, text);
}

// --- Shared blocks: follow-ups and interactions -------------------------------------------------

function followupRow(f, reload, { showLinks = true } = {}) {
  const overdue = !f.done_at && f.due_date < today();
  const due = !f.done_at && f.due_date === today();
  const check = el("input", {
    type: "checkbox",
    checked: !!f.done_at,
    "aria-label": "Done",
    onchange: guard(async () => {
      await api(`/followups/${f.id}`, { method: "PATCH", body: { done: check.checked } });
      await reload();
    }),
  });
  const links = [];
  if (showLinks && f.contact_id) links.push(linkTo("contact", { id: f.contact_id, name: f.contact_name }));
  if (showLinks && f.project_id) links.push(linkTo("project", { id: f.project_id, name: f.project_name }));
  return el("li", { class: `followup${f.done_at ? " done" : ""}${overdue ? " overdue" : ""}${due ? " due" : ""}` },
    check,
    el("span", { class: "grow" }, f.title,
      links.length ? el("span", { class: "muted" }, " · ", ...links.flatMap((l, i) => (i ? [", ", l] : [l]))) : null),
    el("span", { class: "meta" }, fmtDate(f.due_date)),
    el("button", {
      type: "button", class: "icon", title: "Delete", "aria-label": "Delete",
      onclick: guard(async () => {
        if (!confirm(`Delete follow-up "${f.title}"?`)) return;
        await api(`/followups/${f.id}`, { method: "DELETE" });
        await reload();
      }),
    }, "×"),
  );
}

function followupForm(links, reload) {
  const form = el("form", { class: "inline-form" },
    el("input", { name: "title", placeholder: "New follow-up…", required: true, class: "grow" }),
    el("input", { name: "due_date", type: "date", value: addDays(today(), 7), required: true }),
    el("button", { type: "submit" }, "Add"),
  );
  form.addEventListener("submit", guard(async () => {
    await api("/followups", { method: "POST", body: { ...links, ...formData(form) } });
    form.reset();
    form.due_date.value = addDays(today(), 7);
    await reload();
  }));
  return form;
}

function interactionRow(i, reload, other) {
  const link = other && i[`${other}_id`]
    ? linkTo(other, { id: i[`${other}_id`], name: i[`${other}_name`] })
    : null;
  return el("li", { class: "interaction" },
    el("div", { class: "row" },
      el("span", { class: "kind" }, KINDS[i.kind] ?? i.kind),
      link ? el("span", { class: "muted" }, link) : null,
      el("span", { class: "meta grow-left" }, fmtDate(i.happened_at)),
      el("button", {
        type: "button", class: "icon", title: "Delete", "aria-label": "Delete",
        onclick: guard(async () => {
          if (!confirm("Delete this entry?")) return;
          await api(`/interactions/${i.id}`, { method: "DELETE" });
          await reload();
        }),
      }, "×"),
    ),
    el("p", { class: "body" }, i.body),
  );
}

function interactionForm(links, reload, extra) {
  const form = el("form", { class: "stack-form" },
    el("textarea", { name: "body", rows: 3, placeholder: "What happened? Notes, call, meeting…", required: true }),
    el("div", { class: "inline-form" },
      el("select", { name: "kind" }, Object.entries(KINDS).map(([v, t]) => el("option", { value: v }, t))),
      el("input", { name: "happened_at", type: "date", value: today(), required: true }),
      extra ?? null,
      el("button", { type: "submit" }, "Save"),
    ),
  );
  form.addEventListener("submit", guard(async () => {
    const data = formData(form);
    await api("/interactions", { method: "POST", body: { ...links, ...data } });
    form.reset();
    form.happened_at.value = today();
    await reload();
  }));
  return form;
}

function section(title, ...children) {
  return [el("h2", {}, title), ...children];
}

// --- Home: follow-ups due ------------------------------------------------------------------------

export async function initHome() {
  const root = document.getElementById("followups");
  async function reload() {
    try {
      const rows = await api("/followups?open=1");
      const t = today();
      const soon = addDays(t, 7);
      const overdue = rows.filter((f) => f.due_date < t);
      const todays = rows.filter((f) => f.due_date === t);
      const upcoming = rows.filter((f) => f.due_date > t && f.due_date <= soon);
      const later = rows.length - overdue.length - todays.length - upcoming.length;
      const shown = [...overdue, ...todays, ...upcoming];
      render(root,
        el("ul", { class: "list" },
          shown.length ? shown.map((f) => followupRow(f, reload)) : empty("Nothing due this week.")),
        later ? el("p", { class: "muted small" }, `+${later} later`) : null,
        followupForm({}, reload),
      );
    } catch (err) {
      render(root, el("p", { class: "muted" }, "Could not load follow-ups: " + err.message));
    }
  }
  await reload();
}

// --- Contacts ------------------------------------------------------------------------------------

export async function initContacts() {
  const list = document.getElementById("list");
  const search = document.getElementById("search");
  const form = document.getElementById("new");

  async function reload() {
    const rows = await api("/contacts" + (search.value ? `?q=${encodeURIComponent(search.value)}` : ""));
    list.replaceChildren(...(rows.length ? rows.map((c) => el("li", { class: "entity" },
      el("div", { class: "row" },
        linkTo("contact", c),
        el("span", { class: "meta grow-left" },
          c.next_followup ? `→ ${fmtDate(c.next_followup)}` : c.last_interaction ? fmtDate(c.last_interaction) : ""),
      ),
      el("div", { class: "muted small" }, [c.role, c.company].filter(Boolean).join(" · ") || c.email || ""),
    )) : [empty(search.value ? "No matches." : "No contacts yet.")]));
  }

  let timer;
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(guard(reload), 200);
  });
  form.addEventListener("submit", guard(async () => {
    const row = await api("/contacts", { method: "POST", body: formData(form) });
    location.href = `/contact/?id=${row.id}`;
  }));
  await guard(reload)();
}

export async function initContact() {
  const root = document.getElementById("detail");
  const id = idParam();
  let projects = [];

  async function reload() {
    const [c, allProjects] = await Promise.all([api(`/contacts/${id}`), api("/projects")]);
    projects = allProjects;
    document.title = `${c.name} · Admin`;
    const links = { contact_id: c.id };
    const linked = new Set(c.projects.map((p) => p.id));

    render(root,
      el("h1", {}, c.name),
      el("p", { class: "muted" }, [c.role, c.company].filter(Boolean).join(" · ")),
      el("dl", { class: "facts" },
        c.email ? [el("dt", {}, "Email"), el("dd", {}, el("a", { href: `mailto:${c.email}` }, c.email))] : null,
        c.phone ? [el("dt", {}, "Phone"), el("dd", {}, el("a", { href: `tel:${c.phone}` }, c.phone))] : null,
        c.url ? [el("dt", {}, "Web"), el("dd", {}, el("a", { href: c.url, rel: "noopener" }, c.url))] : null,
        c.tags ? [el("dt", {}, "Tags"), el("dd", {}, c.tags)] : null,
      ),
      c.notes ? el("p", { class: "body notes" }, c.notes) : null,
      editForm(c),

      ...section("Follow-ups",
        el("ul", { class: "list" }, c.followups.length
          ? c.followups.map((f) => followupRow({ ...f, contact_id: null }, reload)) : empty("None.")),
        followupForm(links, reload)),

      ...section("Projects",
        el("ul", { class: "list" }, c.projects.length ? c.projects.map((p) => el("li", { class: "row" },
          linkTo("project", p),
          el("span", { class: "muted" }, [p.role, STATUSES[p.status]].filter(Boolean).join(" · ")),
          el("button", {
            type: "button", class: "icon grow-left", title: "Unlink", "aria-label": "Unlink",
            onclick: guard(async () => {
              await api(`/projects/${p.id}/contacts/${c.id}`, { method: "DELETE" });
              await reload();
            }),
          }, "×"),
        )) : empty("Not linked to any project.")),
        linkForm(projects.filter((p) => !linked.has(p.id)), "project", async (projectId, role) => {
          await api(`/projects/${projectId}/contacts/${c.id}`, { method: "PUT", body: { role } });
          await reload();
        }, projects.length)),

      ...section("History",
        interactionForm(links, reload, c.projects.length
          ? el("select", { name: "project_id" }, el("option", { value: "" }, "— no project —"),
            c.projects.map((p) => el("option", { value: p.id }, p.name)))
          : null),
        el("ul", { class: "list timeline" }, c.interactions.length
          ? c.interactions.map((i) => interactionRow(i, reload, "project")) : empty("Nothing yet."))),

      el("p", { class: "danger" }, el("button", {
        type: "button", class: "link",
        onclick: guard(async () => {
          if (!confirm(`Delete ${c.name} and all their history and follow-ups?`)) return;
          await api(`/contacts/${c.id}`, { method: "DELETE" });
          location.href = "/contacts/";
        }),
      }, "Delete contact")),
    );
  }

  function editForm(c) {
    const form = el("form", { class: "stack-form" },
      field("Name", "name", c.name, { required: true }),
      field("Company", "company", c.company),
      field("Role", "role", c.role),
      field("Email", "email", c.email, { type: "email" }),
      field("Phone", "phone", c.phone, { type: "tel" }),
      field("Web", "url", c.url, { type: "url" }),
      field("Tags", "tags", c.tags),
      field("Notes", "notes", c.notes, { rows: 4 }),
      el("div", {}, el("button", { type: "submit" }, "Save")),
    );
    form.addEventListener("submit", guard(async () => {
      await api(`/contacts/${c.id}`, { method: "PATCH", body: formData(form) });
      await reload();
    }));
    return el("details", { class: "edit" }, el("summary", {}, "Edit"), form);
  }

  if (!id) return (location.href = "/contacts/");
  await guard(reload)();
}

// --- Projects ------------------------------------------------------------------------------------

export async function initProjects() {
  const list = document.getElementById("list");
  const search = document.getElementById("search");
  const form = document.getElementById("new");

  async function reload() {
    const rows = await api("/projects" + (search.value ? `?q=${encodeURIComponent(search.value)}` : ""));
    list.replaceChildren(...(rows.length ? rows.map((p) => el("li", { class: `entity status-${p.status}` },
      el("div", { class: "row" },
        linkTo("project", p),
        el("span", { class: "badge" }, STATUSES[p.status] ?? p.status),
        el("span", { class: "meta grow-left" },
          p.next_followup ? `→ ${fmtDate(p.next_followup)}` : p.last_interaction ? fmtDate(p.last_interaction) : ""),
      ),
      el("div", { class: "muted small" },
        [p.client, p.contacts ? `${p.contacts} contact${p.contacts === 1 ? "" : "s"}` : null].filter(Boolean).join(" · ")),
    )) : [empty(search.value ? "No matches." : "No projects yet.")]));
  }

  let timer;
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(guard(reload), 200);
  });
  form.addEventListener("submit", guard(async () => {
    const row = await api("/projects", { method: "POST", body: formData(form) });
    location.href = `/project/?id=${row.id}`;
  }));
  await guard(reload)();
}

export async function initProject() {
  const root = document.getElementById("detail");
  const id = idParam();

  async function reload() {
    const [p, allContacts] = await Promise.all([api(`/projects/${id}`), api("/contacts")]);
    document.title = `${p.name} · Admin`;
    const links = { project_id: p.id };
    const linked = new Set(p.contacts.map((c) => c.id));

    render(root,
      el("h1", {}, p.name, " ", el("span", { class: "badge" }, STATUSES[p.status] ?? p.status)),
      el("p", { class: "muted" }, p.client ?? ""),
      p.url ? el("p", {}, el("a", { href: p.url, rel: "noopener" }, p.url)) : null,
      p.description ? el("p", { class: "body notes" }, p.description) : null,
      editForm(p),

      ...section("Follow-ups",
        el("ul", { class: "list" }, p.followups.length
          ? p.followups.map((f) => followupRow({ ...f, project_id: null }, reload)) : empty("None.")),
        followupForm(links, reload)),

      ...section("People",
        el("ul", { class: "list" }, p.contacts.length ? p.contacts.map((c) => el("li", { class: "row" },
          linkTo("contact", c),
          el("span", { class: "muted" }, [c.role, c.company].filter(Boolean).join(" · ")),
          el("button", {
            type: "button", class: "icon grow-left", title: "Unlink", "aria-label": "Unlink",
            onclick: guard(async () => {
              await api(`/projects/${p.id}/contacts/${c.id}`, { method: "DELETE" });
              await reload();
            }),
          }, "×"),
        )) : empty("Nobody linked yet.")),
        linkForm(allContacts.filter((c) => !linked.has(c.id)), "contact", async (contactId, role) => {
          await api(`/projects/${p.id}/contacts/${contactId}`, { method: "PUT", body: { role } });
          await reload();
        }, allContacts.length)),

      ...section("History",
        interactionForm(links, reload, p.contacts.length
          ? el("select", { name: "contact_id" }, el("option", { value: "" }, "— no contact —"),
            p.contacts.map((c) => el("option", { value: c.id }, c.name)))
          : null),
        el("ul", { class: "list timeline" }, p.interactions.length
          ? p.interactions.map((i) => interactionRow(i, reload, "contact")) : empty("Nothing yet."))),

      el("p", { class: "danger" }, el("button", {
        type: "button", class: "link",
        onclick: guard(async () => {
          if (!confirm(`Delete ${p.name} and all its history and follow-ups?`)) return;
          await api(`/projects/${p.id}`, { method: "DELETE" });
          location.href = "/projects/";
        }),
      }, "Delete project")),
    );
  }

  function editForm(p) {
    const form = el("form", { class: "stack-form" },
      field("Name", "name", p.name, { required: true }),
      field("Status", "status", p.status, { options: STATUSES }),
      field("Client", "client", p.client),
      field("Web", "url", p.url, { type: "url" }),
      field("Description", "description", p.description, { rows: 4 }),
      el("div", {}, el("button", { type: "submit" }, "Save")),
    );
    form.addEventListener("submit", guard(async () => {
      await api(`/projects/${p.id}`, { method: "PATCH", body: formData(form) });
      await reload();
    }));
    return el("details", { class: "edit" }, el("summary", {}, "Edit"), form);
  }

  if (!id) return (location.href = "/projects/");
  await guard(reload)();
}

/** "Link a project/contact" row: a select of the ones not linked yet plus an optional role. */
function linkForm(options, kind, onLink, total) {
  if (!options.length) {
    if (total) return null;
    return el("p", { class: "muted small" },
      kind === "project" ? el("a", { href: "/projects/" }, "Create a project") : el("a", { href: "/contacts/" }, "Create a contact"),
      " to link it here.");
  }
  const form = el("form", { class: "inline-form" },
    el("select", { name: "id", required: true, class: "grow" },
      el("option", { value: "" }, kind === "project" ? "Link a project…" : "Link a contact…"),
      options.map((o) => el("option", { value: o.id }, o.name))),
    el("input", { name: "role", placeholder: "Role (optional)" }),
    el("button", { type: "submit" }, "Link"),
  );
  form.addEventListener("submit", guard(async () => {
    const { id, role } = formData(form);
    await onLink(id, role);
  }));
  return form;
}
