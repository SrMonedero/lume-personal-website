// Worker in front of the static site built by Lume (`_site/`).
//
// - quique.info / www.quique.info: serves the public site; anything under /admin is a 404.
// - admin.quique.info: serves `_site/admin/` at its root, but only to requests that carry a
//   valid Cloudflare Access token. Access does the login (in the Zero Trust panel); this check
//   is a second lock so the private pages never leak if the Access app is missing or misconfigured.

import { crmResponse } from "./crm.ts";
import { statusResponse } from "./status.ts";

interface Env {
  ASSETS: Fetcher;
  /** D1 database `quique-crm` (schema in migrations/). */
  DB: D1Database;
  /** e.g. "quique.cloudflareaccess.com" (Zero Trust → Settings → Team domain). */
  ACCESS_TEAM_DOMAIN: string;
  /** The Access application's "Application Audience (AUD) Tag". */
  ACCESS_AUD: string;
}

const ADMIN_HOST = "admin.quique.info";
const ADMIN_PREFIX = "/admin";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.hostname !== ADMIN_HOST) {
      if (url.pathname === ADMIN_PREFIX || url.pathname.startsWith(`${ADMIN_PREFIX}/`)) {
        return notFound();
      }
      return env.ASSETS.fetch(request);
    }

    const identity = await verifyAccess(request, env);
    if (!identity) {
      return new Response("Forbidden", { status: 403, headers: privateHeaders() });
    }

    if (url.pathname === "/api/status") {
      return withPrivateHeaders(await statusResponse(env.ASSETS));
    }

    if (url.pathname.startsWith("/api/crm/")) {
      return withPrivateHeaders(await crmResponse(request, env, url.pathname.slice("/api/crm".length)));
    }

    // Map admin.quique.info/<path> → _site/admin/<path>.
    const assetUrl = new URL(url);
    assetUrl.pathname = ADMIN_PREFIX + url.pathname;
    let response = await env.ASSETS.fetch(new Request(assetUrl, request));

    // Shared assets of the public site (e.g. /styles.css) are served as they are.
    if (response.status === 404) {
      response = await env.ASSETS.fetch(request);
    }

    return withPrivateHeaders(stripPrefixFromRedirect(response));
  },
} satisfies ExportedHandler<Env>;

// --- Cloudflare Access token check ---------------------------------------------------------

interface Jwk extends JsonWebKey {
  kid: string;
}

let jwksCache: { keys: Jwk[]; fetchedAt: number } | undefined;
const JWKS_TTL_MS = 60 * 60 * 1000;

async function getKeys(teamDomain: string, forceRefresh = false): Promise<Jwk[]> {
  if (!forceRefresh && jwksCache && Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS) {
    return jwksCache.keys;
  }
  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access certs: HTTP ${res.status}`);
  const { keys } = (await res.json()) as { keys: Jwk[] };
  jwksCache = { keys, fetchedAt: Date.now() };
  return keys;
}

/** Returns the user's email when the request has a valid Access token, otherwise null. */
async function verifyAccess(request: Request, env: Env): Promise<string | null> {
  // Fail closed: without configuration nobody gets in.
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return null;

  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return null;

  try {
    const [headerB64, payloadB64, signatureB64] = token.split(".");
    if (!headerB64 || !payloadB64 || !signatureB64) return null;

    const header = JSON.parse(decodeText(headerB64)) as { alg?: string; kid?: string };
    if (header.alg !== "RS256" || !header.kid) return null;

    let jwk = (await getKeys(env.ACCESS_TEAM_DOMAIN)).find((k) => k.kid === header.kid);
    if (!jwk) {
      // Access rotates its keys; refresh once before giving up.
      jwk = (await getKeys(env.ACCESS_TEAM_DOMAIN, true)).find((k) => k.kid === header.kid);
    }
    if (!jwk) return null;

    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      decodeBytes(signatureB64),
      new TextEncoder().encode(`${headerB64}.${payloadB64}`),
    );
    if (!valid) return null;

    const payload = JSON.parse(decodeText(payloadB64)) as {
      aud?: string | string[];
      iss?: string;
      exp?: number;
      nbf?: number;
      email?: string;
    };
    const now = Math.floor(Date.now() / 1000);
    const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];

    if (!audiences.includes(env.ACCESS_AUD)) return null;
    if (payload.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return null;
    if (typeof payload.exp !== "number" || payload.exp < now) return null;
    if (typeof payload.nbf === "number" && payload.nbf > now) return null;

    return payload.email ?? "unknown";
  } catch {
    return null;
  }
}

function decodeBytes(base64url: string): Uint8Array {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

function decodeText(base64url: string): string {
  return new TextDecoder().decode(decodeBytes(base64url));
}

// --- Response helpers ----------------------------------------------------------------------

function notFound(): Response {
  return new Response("Not found", { status: 404 });
}

function privateHeaders(): HeadersInit {
  return {
    "Cache-Control": "private, no-store",
    "X-Robots-Tag": "noindex, nofollow",
  };
}

function withPrivateHeaders(response: Response): Response {
  const res = new Response(response.body, response);
  for (const [name, value] of Object.entries(privateHeaders())) res.headers.set(name, value);
  return res;
}

/** The assets layer redirects e.g. /admin/notes → /admin/notes/; drop the /admin prefix. */
function stripPrefixFromRedirect(response: Response): Response {
  const location = response.headers.get("Location");
  if (!location || !location.startsWith(`${ADMIN_PREFIX}/`)) return response;
  const res = new Response(response.body, response);
  res.headers.set("Location", location.slice(ADMIN_PREFIX.length));
  return res;
}
