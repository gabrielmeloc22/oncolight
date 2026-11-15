import { createHash, randomBytes } from "node:crypto";
import type { Db } from "./db.js";

/**
 * The mediador's nine endpoints, over `Request`/`Response`; `node:http`
 * adapts to it in server.ts. The payload is never parsed — dedup runs on
 * `opId` alone. Every response, including errors, carries CORS headers,
 * or a browser's fetch treats a 401/413 as a bare network failure.
 */

/** Cap on one pull's page; the exchange repeats the call until caught up. */
const PULL_LIMIT = 500;

/** How long an admission grant stays redeemable after it is issued. */
const GRANT_TTL_MINUTES = 10;
const GRANT_TTL_MS = GRANT_TTL_MINUTES * 60 * 1000;

/** Vite's dev-server default port. */
export const DEFAULT_ALLOWED_ORIGIN = "http://localhost:5173";

/** Headers every response — preflight, success, or error — carries. */
export function corsHeaders(allowedOrigin: string): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** `Headers.get` is case-insensitive already, so no fallback lookup here. */
function bearerToken(req: Request): string | undefined {
  const header = req.headers.get("Authorization");
  if (!header) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match?.[1];
}

/**
 * A refused caller carries which refusal it is. A revoked device has to be able to
 * tell that its access was withdrawn from a token the mediador simply does not
 * know, because only the first means "erase what you hold".
 */
type Caller =
  | { readonly ok: true; readonly replicaId: string }
  | { readonly ok: false; readonly revoked: boolean };

/** The raw token is never stored; only its hash is looked up. */
function authenticate(req: Request, db: Db): Caller {
  const token = bearerToken(req);
  if (!token) return { ok: false, revoked: false };
  const found = db.replicaForToken(hashToken(token));
  if (!found) return { ok: false, revoked: false };
  if (found.revoked) return { ok: false, revoked: true };
  return { ok: true, replicaId: found.replicaId };
}

function refuse(caller: { readonly revoked: boolean }): Response {
  return caller.revoked
    ? jsonResponse(403, { error: "revoked" })
    : jsonResponse(401, { error: "unauthorized" });
}

async function readJsonBody(req: Request): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    return { ok: true, value: await req.json() };
  } catch {
    return { ok: false };
  }
}

async function handleRegisterReplica(req: Request, db: Db): Promise<Response> {
  const body = await readJsonBody(req);
  if (!body.ok) return jsonResponse(400, { error: "invalid JSON body" });

  const value = body.value as { replicaId?: unknown; grant?: unknown } | null;
  const replicaId = value?.replicaId;
  if (typeof replicaId !== "string" || replicaId.length === 0) {
    return jsonResponse(400, { error: "replicaId is required" });
  }

  // 256-bit token; only its hash is stored, so a DB dump yields no working
  // credential.
  const token = randomBytes(32).toString("hex");
  const grant = value?.grant;

  // A grant is how a replica beyond the bootstrap one gets in. Used,
  // expired and forged all refuse identically, so a presented grant never
  // tells an attacker which of the three it was.
  if (typeof grant === "string") {
    if (!db.redeemGrant(hashToken(grant), Date.now()).ok) {
      return jsonResponse(403, { error: "invalid, expired, or already used admission grant" });
    }
    db.registerReplica(replicaId, hashToken(token), true);
    return jsonResponse(201, { token });
  }

  const result = db.registerReplica(replicaId, hashToken(token));
  if (!result.ok) {
    return jsonResponse(409, { error: "this workspace already has a registered replica" });
  }

  return jsonResponse(201, { token });
}

async function handleCreateAdmission(req: Request, db: Db): Promise<Response> {
  const caller = authenticate(req, db);
  if (!caller.ok) return refuse(caller);

  // Only the hash is stored; the plaintext grant is handed back once, now.
  const grant = randomBytes(32).toString("hex");
  db.createGrant(hashToken(grant), Date.now() + GRANT_TTL_MS);

  // The validity travels with the grant: the screen that shows it cannot import
  // this constant, and a hardcoded duration there would drift from this one.
  return jsonResponse(201, { grant, validForMinutes: GRANT_TTL_MINUTES });
}

type PublishItem = { readonly opId: string; readonly payload: string };

function isPublishItem(value: unknown): value is PublishItem {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { opId?: unknown }).opId === "string" &&
    typeof (value as { payload?: unknown }).payload === "string"
  );
}

async function handlePublish(req: Request, db: Db): Promise<Response> {
  const caller = authenticate(req, db);
  if (!caller.ok) return refuse(caller);

  const body = await readJsonBody(req);
  if (!body.ok || !Array.isArray(body.value) || !body.value.every(isPublishItem)) {
    return jsonResponse(400, { error: "expected an array of { opId, payload }" });
  }

  let accepted = 0;
  for (const { opId, payload } of body.value) {
    if (db.append(opId, payload).inserted) accepted++;
  }

  return jsonResponse(200, { accepted });
}

function handlePull(req: Request, db: Db, url: URL): Response {
  const caller = authenticate(req, db);
  if (!caller.ok) return refuse(caller);

  const requested = Number(url.searchParams.get("since") ?? "0");
  const mark = Number.isFinite(requested) ? requested : 0;

  return jsonResponse(200, db.since(mark, PULL_LIMIT));
}

function handleListReplicas(req: Request, db: Db): Response {
  const caller = authenticate(req, db);
  if (!caller.ok) return refuse(caller);

  return jsonResponse(200, db.listReplicas());
}

async function handleRevoke(req: Request, db: Db): Promise<Response> {
  const caller = authenticate(req, db);
  if (!caller.ok) return refuse(caller);

  const body = await readJsonBody(req);
  const replicaId = (body.ok ? body.value : null) as { replicaId?: unknown } | null;
  if (typeof replicaId?.replicaId !== "string" || replicaId.replicaId.length === 0) {
    return jsonResponse(400, { error: "replicaId is required" });
  }

  // Revoking yourself would leave nobody able to revoke anyone, and the device
  // asking is the one device guaranteed to still be reachable.
  if (replicaId.replicaId === caller.replicaId) {
    return jsonResponse(409, { error: "a device cannot revoke itself" });
  }

  return jsonResponse(200, db.revokeReplica(replicaId.replicaId));
}

type EraseRequest = { readonly opIds: readonly string[] };

function isEraseRequest(value: unknown): value is EraseRequest {
  const opIds = (value as { opIds?: unknown } | null)?.opIds;
  return Array.isArray(opIds) && opIds.every((opId) => typeof opId === "string");
}

async function handleErase(req: Request, db: Db): Promise<Response> {
  const caller = authenticate(req, db);
  if (!caller.ok) return refuse(caller);

  const body = await readJsonBody(req);
  if (!body.ok || !isEraseRequest(body.value)) {
    return jsonResponse(400, { error: "expected { opIds: string[] }" });
  }

  // Counts only the ids newly tombstoned, so a repeat of the same request
  // reports zero rather than claiming to have erased them again.
  return jsonResponse(200, db.erase(body.value.opIds));
}

function handlePullErasures(req: Request, db: Db, url: URL): Response {
  const caller = authenticate(req, db);
  if (!caller.ok) return refuse(caller);

  const requested = Number(url.searchParams.get("since") ?? "0");
  const mark = Number.isFinite(requested) ? requested : 0;

  return jsonResponse(200, db.erasedSince(mark, PULL_LIMIT));
}

export async function handle(
  req: Request,
  db: Db,
  allowedOrigin: string = DEFAULT_ALLOWED_ORIGIN,
): Promise<Response> {
  const url = new URL(req.url);

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(allowedOrigin) });
  }

  const response = await routeRequest(req, db, url);
  for (const [name, value] of Object.entries(corsHeaders(allowedOrigin))) {
    response.headers.set(name, value);
  }
  return response;
}

async function routeRequest(req: Request, db: Db, url: URL): Promise<Response> {
  if (req.method === "GET" && url.pathname === "/health") {
    return jsonResponse(200, { status: "ok" });
  }

  if (req.method === "POST" && url.pathname === "/replicas") {
    return handleRegisterReplica(req, db);
  }

  if (req.method === "POST" && url.pathname === "/admissions") {
    return handleCreateAdmission(req, db);
  }

  if (req.method === "POST" && url.pathname === "/log") {
    return handlePublish(req, db);
  }

  if (req.method === "GET" && url.pathname === "/log") {
    return handlePull(req, db, url);
  }

  if (req.method === "GET" && url.pathname === "/replicas") {
    return handleListReplicas(req, db);
  }

  if (req.method === "POST" && url.pathname === "/revocations") {
    return handleRevoke(req, db);
  }

  if (req.method === "POST" && url.pathname === "/erasures") {
    return handleErase(req, db);
  }

  if (req.method === "GET" && url.pathname === "/erasures") {
    return handlePullErasures(req, db, url);
  }

  return jsonResponse(404, { error: "not found" });
}
