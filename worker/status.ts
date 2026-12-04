// Uptime check of my projects, shown on admin.quique.info (see admin/index.vto).
// Edit this list to add or remove projects.

export interface Project {
  name: string;
  url: string;
}

export const PROJECTS: Project[] = [
  { name: "quique.info", url: "https://quique.info/" },
  { name: "The Left Bit", url: "https://www.theleftbit.com/" },
  { name: "BOE Fácil", url: "https://boefacil.com/" },
  { name: "LaGuiaDeMI", url: "https://laguiademi.com/" },
  { name: "krdb", url: "https://krdb.app/" },
  { name: "Sobremesa", url: "https://sobremesa.quique.info/" },
  { name: "Secreto", url: "https://secreto.quique.info/" },
  { name: "Lemon", url: "https://lemon.quique.info/" },
  { name: "BeWelhome", url: "https://bewelhome.com/" },
  { name: "Cinecito", url: "https://cinecito.quique.info/" },
  { name: "GDQ", url: "https://gdq.quique.info/" },
  { name: "IMPÍO", url: "https://impio.quique.info/" },
];

/**
 * up: answered 2xx/3xx · access: answered with the Cloudflare Access login (edge is up,
 * the app behind it isn't checked) · error: answered 4xx · down: 5xx, timeout or no answer.
 */
export type State = "up" | "access" | "error" | "down";

export interface ProjectStatus extends Project {
  state: State;
  code: number | null;
  ms: number | null;
  detail?: string;
}

const TIMEOUT_MS = 8000;

// Hosts served by this same Worker. Cloudflare doesn't let a Worker fetch its own custom
// domain (loop protection), so these are checked against the Worker's own assets instead.
const SELF_HOSTS = new Set(["quique.info", "www.quique.info"]);

async function check(project: Project, assets: Fetcher): Promise<ProjectStatus> {
  const started = Date.now();
  try {
    const request = new Request(project.url, {
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "User-Agent": "quique.info-status/1.0" },
    });
    const res = SELF_HOSTS.has(new URL(project.url).hostname)
      ? await assets.fetch(request)
      : await fetch(request);
    const ms = Date.now() - started;
    await res.body?.cancel();

    const location = res.headers.get("Location") ?? "";
    const code = res.status;
    if (code >= 300 && code < 400 && location.includes(".cloudflareaccess.com")) {
      return { ...project, state: "access", code, ms };
    }
    if (code < 400) return { ...project, state: "up", code, ms };
    if (code < 500) return { ...project, state: "error", code, ms };
    return { ...project, state: "down", code, ms };
  } catch (err) {
    const timedOut = err instanceof DOMException && err.name === "TimeoutError";
    return {
      ...project,
      state: "down",
      code: null,
      ms: timedOut ? TIMEOUT_MS : null,
      detail: timedOut ? "timeout" : String((err as Error)?.message ?? err).slice(0, 40),
    };
  }
}

export async function statusResponse(assets: Fetcher): Promise<Response> {
  const results = await Promise.all(PROJECTS.map((p) => check(p, assets)));
  return Response.json({ checkedAt: new Date().toISOString(), results });
}
