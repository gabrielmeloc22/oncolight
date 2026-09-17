import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";
import { openDb } from "./db.js";
import { corsHeaders, DEFAULT_ALLOWED_ORIGIN, handle } from "./handle.js";

/** The mediador's `node:http` boundary: converts sockets to the
 * `Request`/`Response` pair `handle` speaks. There is no cryptographic
 * envelope yet; `boot` refuses to start unless `ONCOLIGHT_INSECURE_DEV=1`
 * is set. */

const DEFAULT_DB_PATH = "/data/oncolight.db";
const DEFAULT_PORT = 3000;

/** Cap on a single publish request body, in bytes. */
export const MAX_BODY_BYTES = 8 * 1024 * 1024;

/** Thrown when a body exceeds `MAX_BODY_BYTES`; lets the listener answer 413 instead of 500. */
export class PayloadTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PayloadTooLargeError";
  }
}

/** Refuses anything past `limit` while still streaming — never after the
 * whole body has been read. */
function readBody(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // Content-Length is client-supplied and may be wrong; the streaming
    // cap below is the real enforcement.
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > limit) {
      reject(
        new PayloadTooLargeError(
          `declared body of ${declared} bytes exceeds the ${limit}-byte cap`,
        ),
      );
      return;
    }

    const chunks: Buffer[] = [];
    let size = 0;
    let refused = false;

    req.on("data", (chunk: Buffer) => {
      if (refused) return;
      size += chunk.length;
      if (size > limit) {
        refused = true;
        chunks.length = 0;
        reject(new PayloadTooLargeError(`body exceeds the ${limit}-byte cap`));
        return;
      }
      chunks.push(chunk);
    });
    // Not paused after refusing, so the stream keeps draining.
    req.on("end", () => {
      if (!refused) resolve(Buffer.concat(chunks));
    });
    req.on("error", (error) => {
      if (!refused) reject(error);
    });
  });
}

/** A `GET`/`HEAD` request never gets a `body` init option — the Fetch API rejects one, even when empty. */
export async function toWebRequest(req: IncomingMessage): Promise<Request> {
  const body = await readBody(req);
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    for (const one of Array.isArray(value) ? value : [value]) headers.append(name, one);
  }

  const method = req.method ?? "GET";
  const hasBody = body.length > 0 && method !== "GET" && method !== "HEAD";
  // Buffer doesn't structurally match BodyInit here, so it's copied into a plain Uint8Array.
  return new Request(url, { method, headers, body: hasBody ? new Uint8Array(body) : null });
}

export async function sendWebResponse(response: Response, res: ServerResponse): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, name) => {
    res.setHeader(name, value);
  });
  res.end(Buffer.from(await response.arrayBuffer()));
}

/** Throws unless `ONCOLIGHT_INSECURE_DEV` is exactly `"1"`. */
function assertUnsealedBuildAcknowledged(env: NodeJS.ProcessEnv): void {
  if (env.ONCOLIGHT_INSECURE_DEV !== "1") {
    throw new Error(
      "refusing to start: this build has no cryptographic envelope " +
        "and stores/transmits clinical operations UNSEALED. Set ONCOLIGHT_INSECURE_DEV=1 " +
        "to acknowledge this and start anyway — for local development only, never a pilot.",
    );
  }
}

/** `ONCOLIGHT_REOPEN_SIGNUP=1`: admission stays open to any device for this boot. */
function reopenSignupRequested(env: NodeJS.ProcessEnv): boolean {
  return env.ONCOLIGHT_REOPEN_SIGNUP === "1";
}

/** Answers 413 or 500. Node 15+ ends the process on an unhandled rejection,
 * so every reject path in `boot`'s listener must land here; bypasses
 * `handle`, so it sets its own CORS headers. */
function reportFailedRequest(error: unknown, res: ServerResponse, allowedOrigin: string): void {
  const tooLarge = error instanceof PayloadTooLargeError;
  console.error("oncolight-mediador: request failed", error);
  if (res.headersSent || res.writableEnded) return;
  res.statusCode = tooLarge ? 413 : 500;
  res.setHeader("Content-Type", "application/json");
  for (const [name, value] of Object.entries(corsHeaders(allowedOrigin))) {
    res.setHeader(name, value);
  }
  res.end(JSON.stringify({ error: tooLarge ? "payload too large" : "internal error" }));
}

/** Opens storage at `ONCOLIGHT_DB_PATH` (default `/data/oncolight.db`) and
 * returns a server wired to `handle`, not yet listening.
 * `ONCOLIGHT_ALLOWED_ORIGIN` sets CORS's one admitted origin. */
export function boot(env: NodeJS.ProcessEnv = process.env): Server {
  assertUnsealedBuildAcknowledged(env);

  console.warn(
    "oncolight-mediador: starting UNSEALED — no cryptographic envelope in this build. " +
      "Do not deploy this build to a pilot.",
  );

  const allowReopen = reopenSignupRequested(env);
  if (allowReopen) {
    console.warn(
      "oncolight-mediador: ONCOLIGHT_REOPEN_SIGNUP=1 — admission is OPEN. Any device " +
        "reaching this server can register and read the whole log, with no limit, until " +
        "this is unset and the server restarted. Unset it as soon as the devices you " +
        "intended have registered.",
    );
  }

  const db = openDb(env.ONCOLIGHT_DB_PATH ?? DEFAULT_DB_PATH, { allowReopen });
  const allowedOrigin = env.ONCOLIGHT_ALLOWED_ORIGIN ?? DEFAULT_ALLOWED_ORIGIN;
  return createServer(async (req, res) => {
    try {
      const webRequest = await toWebRequest(req);
      const webResponse = await handle(webRequest, db, allowedOrigin);
      await sendWebResponse(webResponse, res);
    } catch (error) {
      reportFailedRequest(error, res, allowedOrigin);
    }
  });
}

// Only runs when this file is executed directly, not on import.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = boot();
  const port = Number(process.env.ONCOLIGHT_PORT ?? DEFAULT_PORT);
  server.listen(port, () => {
    console.warn(`oncolight-mediador: listening on :${port}`);
  });
}
