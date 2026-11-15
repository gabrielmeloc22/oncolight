import { createHash, randomBytes } from "node:crypto";
import type { BlobStore } from "./blobs.js";
import type { Db } from "./db.js";

/**
 * The mediador's twelve endpoints, over `Request`/`Response`; `node:http`
 * adapts to it in server.ts. The payload is never parsed — dedup runs on
 * `opId` alone. Every response, including errors, carries CORS headers,
 * or a browser's fetch treats a 401/413 as a bare network failure.
 */

/** Cap on one pull's page; the exchange repeats the call until caught up. */
const PULL_LIMIT = 500;

/**
 * Every photograph is compressed on the phone before it is sealed, which puts
 * one at a few hundred KB. This is the backstop rather than the target, sized
 * so one volume holds the pilot. It sits under the 8 MB whole-body cap
 * server.ts already enforces while streaming.
 */
export const MAX_BLOB_BYTES = 1024 * 1024;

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

type EraseRequest = {
  readonly opIds: readonly string[];
  /** Blobs the erased operations named; the mediador cannot read them to find out. */
  readonly blobNames?: readonly string[];
};

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isEraseRequest(value: unknown): value is EraseRequest {
  const body = value as { opIds?: unknown; blobNames?: unknown } | null;
  if (!isStringArray(body?.opIds)) return false;
  return body.blobNames === undefined || isStringArray(body.blobNames);
}

async function handleErase(req: Request, db: Db, blobs: BlobStore): Promise<Response> {
  const caller = authenticate(req, db);
  if (!caller.ok) return refuse(caller);

  const body = await readJsonBody(req);
  if (!body.ok || !isEraseRequest(body.value)) {
    return jsonResponse(400, { error: "expected { opIds: string[], blobNames?: string[] }" });
  }

  // The operation and the photograph it named go together, or a blob outlives
  // the only record that it ever existed and nothing is left to name it by.
  let blobsRemoved = 0;
  for (const name of body.value.blobNames ?? []) {
    if ((await blobs.remove(name)).removed) blobsRemoved++;
  }

  // Counts only the ids newly tombstoned, so a repeat of the same request
  // reports zero rather than claiming to have erased them again.
  return jsonResponse(200, { ...db.erase(body.value.opIds), blobsRemoved });
}

/**
 * Which of these the mediador does not hold. A replica asks once a cycle and
 * learns both what to send and what it is waiting on, rather than keeping its
 * own idea of what the server has, which a restored volume would make a lie.
 */
async function handleMissingBlobs(req: Request, db: Db, blobs: BlobStore): Promise<Response> {
  const caller = authenticate(req, db);
  if (!caller.ok) return refuse(caller);

  const body = await readJsonBody(req);
  const names = (body.ok ? body.value : null) as { names?: unknown } | null;
  if (!isStringArray(names?.names)) {
    return jsonResponse(400, { error: "expected { names: string[] }" });
  }

  const missing: string[] = [];
  for (const name of new Set(names.names)) {
    if (!(await blobs.has(name))) missing.push(name);
  }
  return jsonResponse(200, { missing });
}

async function handleStoreBlob(
  req: Request,
  db: Db,
  blobs: BlobStore,
  name: string,
): Promise<Response> {
  const caller = authenticate(req, db);
  if (!caller.ok) return refuse(caller);

  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.byteLength === 0) return jsonResponse(400, { error: "empty body" });
  if (bytes.byteLength > MAX_BLOB_BYTES) {
    return jsonResponse(413, { error: `a blob may not exceed ${MAX_BLOB_BYTES} bytes` });
  }

  // Keyed on the contents, so the same photograph sent twice is one photograph.
  if (!(await blobs.put(name, bytes)).stored) {
    return jsonResponse(400, { error: "the body does not hash to the name it was sent under" });
  }
  return jsonResponse(201, { stored: true });
}

async function handleFetchBlob(
  req: Request,
  db: Db,
  blobs: BlobStore,
  name: string,
): Promise<Response> {
  const caller = authenticate(req, db);
  if (!caller.ok) return refuse(caller);

  const stored = await blobs.get(name);
  if (stored === undefined) return jsonResponse(404, { error: "not found" });

  // Copied into an array of its own: `readFile` answers a Buffer over a pooled
  // ArrayBuffer, which is not a body a Response will take.
  return new Response(new Uint8Array(stored), {
    status: 200,
    headers: {
      // Sealed bytes, not an image: nothing here can be rendered without the
      // patient's key. The name is the contents, so the body can never change,
      // and it is one patient's photograph, so no shared cache may keep it.
      "Content-Type": "application/octet-stream",
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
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
  blobs: BlobStore,
  allowedOrigin: string = DEFAULT_ALLOWED_ORIGIN,
): Promise<Response> {
  const url = new URL(req.url);

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(allowedOrigin) });
  }

  const response = await routeRequest(req, db, blobs, url);
  for (const [name, value] of Object.entries(corsHeaders(allowedOrigin))) {
    response.headers.set(name, value);
  }
  return response;
}

async function routeRequest(req: Request, db: Db, blobs: BlobStore, url: URL): Promise<Response> {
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
    return handleErase(req, db, blobs);
  }

  if (req.method === "GET" && url.pathname === "/erasures") {
    return handlePullErasures(req, db, url);
  }

  // Before the hash route below, which a plain word could never match anyway.
  if (req.method === "POST" && url.pathname === "/blobs/missing") {
    return handleMissingBlobs(req, db, blobs);
  }

  // A name that is not a hash falls through to 404 rather than reaching storage.
  const blobName = /^\/blobs\/([0-9a-f]{64})$/.exec(url.pathname)?.[1];
  if (blobName !== undefined) {
    if (req.method === "POST") return handleStoreBlob(req, db, blobs, blobName);
    if (req.method === "GET") return handleFetchBlob(req, db, blobs, blobName);
  }

  return jsonResponse(404, { error: "not found" });
}
