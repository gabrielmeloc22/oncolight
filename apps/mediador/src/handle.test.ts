import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type BlobStore, openBlobs } from "./blobs.js";
import { type Db, openDb } from "./db.js";
import { handle, MAX_BLOB_BYTES } from "./handle.js";

const BASE = "https://mediador.local";

// The log is in memory, so the photographs get a directory of their own per test.
let blobDirectory = "";
let blobs: BlobStore;

beforeEach(() => {
  blobDirectory = mkdtempSync(join(tmpdir(), "oncolight-handle-"));
  blobs = openBlobs(blobDirectory);
});

afterEach(() => {
  rmSync(blobDirectory, { recursive: true, force: true });
});

function hashOf(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

async function registerReplica(db: Db, replicaId: string): Promise<string> {
  const res = await handle(
    new Request(`${BASE}/replicas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ replicaId }),
    }),
    db,
    blobs,
  );
  const body = (await res.json()) as { token: string };
  return body.token;
}

function joinReplica(db: Db, replicaId: string, grant?: string): Promise<Response> {
  return handle(
    new Request(`${BASE}/replicas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ replicaId, grant }),
    }),
    db,
    blobs,
  );
}

async function createAdmission(db: Db, token: string): Promise<string> {
  const res = await handle(
    new Request(`${BASE}/admissions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    }),
    db,
    blobs,
  );
  const body = (await res.json()) as { grant: string };
  return body.grant;
}

function erase(db: Db, token: string, opIds: readonly string[]): Promise<Response> {
  return handle(
    new Request(`${BASE}/erasures`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ opIds }),
    }),
    db,
    blobs,
  );
}

/** Pulls the way a replica does: a short page is not the end, only an empty one is. */
async function drain(
  db: Db,
  token: string,
  path: string,
): Promise<{ pages: number; marks: number[] }> {
  const headers = { Authorization: `Bearer ${token}` };
  const marks: number[] = [];
  let pages = 0;
  let since = 0;

  for (;;) {
    const res = await handle(new Request(`${BASE}${path}?since=${since}`, { headers }), db, blobs);
    const rows = (await res.json()) as { mark: number }[];
    pages++;
    const last = rows.at(-1);
    if (last === undefined) return { pages, marks };
    for (const row of rows) marks.push(row.mark);
    // Guards the loop rather than the server: a page that fails to advance
    // the cursor would otherwise hang the suite instead of failing it.
    if (last.mark <= since) throw new Error(`a page did not advance past mark ${since}`);
    since = last.mark;
  }
}

describe("handle", () => {
  let db: Db;

  beforeEach(() => {
    db = openDb(":memory:");
  });

  describe("POST /replicas", () => {
    it("mints a token for the first replica", async () => {
      const res = await handle(
        new Request(`${BASE}/replicas`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ replicaId: "replica-a" }),
        }),
        db,
        blobs,
      );

      expect(res.status).toBe(201);
      const body = (await res.json()) as { token: string };
      expect(typeof body.token).toBe("string");
      expect(body.token.length).toBeGreaterThan(0);
      expect(db.replicaForToken(hashOf(body.token))?.replicaId).toBe("replica-a");
    });

    it("refuses a second replica with 409 when no grant is presented", async () => {
      await registerReplica(db, "replica-a");

      const res = await joinReplica(db, "replica-b");

      expect(res.status).toBe(409);
      expect(db.replicaCount()).toBe(1);
    });

    it("registers a second replica with a valid admission grant", async () => {
      const tokenA = await registerReplica(db, "replica-a");
      const grant = await createAdmission(db, tokenA);

      const res = await joinReplica(db, "replica-b", grant);

      expect(res.status).toBe(201);
      const body = (await res.json()) as { token: string };
      expect(db.replicaForToken(hashOf(body.token))?.replicaId).toBe("replica-b");
      expect(db.replicaCount()).toBe(2);
    });
  });

  describe("POST /admissions", () => {
    it("refuses to mint a grant without a token", async () => {
      const res = await handle(new Request(`${BASE}/admissions`, { method: "POST" }), db, blobs);

      expect(res.status).toBe(401);
    });

    it("mints a one-time grant for an already-admitted replica", async () => {
      const tokenA = await registerReplica(db, "replica-a");

      const grant = await createAdmission(db, tokenA);

      expect(typeof grant).toBe("string");
      expect(grant.length).toBeGreaterThan(0);
      const res = await joinReplica(db, "replica-b", grant);
      expect(res.status).toBe(201);
    });

    it("answers 403 identically for a used, an expired and a forged grant", async () => {
      const tokenA = await registerReplica(db, "replica-a");
      const usedGrant = await createAdmission(db, tokenA);
      const firstUse = await joinReplica(db, "replica-used", usedGrant);
      expect(firstUse.status).toBe(201);

      const expiredGrant = "expired-grant-plaintext";
      db.createGrant(hashOf(expiredGrant), Date.now() - 1);

      const forgedGrant = "never-issued-grant-plaintext";

      const [used, expired, forged] = await Promise.all([
        joinReplica(db, "replica-used-again", usedGrant),
        joinReplica(db, "replica-expired", expiredGrant),
        joinReplica(db, "replica-forged", forgedGrant),
      ]);

      const [usedBody, expiredBody, forgedBody] = await Promise.all([
        used.text(),
        expired.text(),
        forged.text(),
      ]);

      expect(new Set([used.status, expired.status, forged.status])).toEqual(new Set([403]));
      expect(usedBody).toBe(forgedBody);
      expect(expiredBody).toBe(forgedBody);
    });
  });

  describe("authorization on /log", () => {
    it("refuses log access without a token", async () => {
      const getRes = await handle(new Request(`${BASE}/log?since=0`), db, blobs);
      const postRes = await handle(
        new Request(`${BASE}/log`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify([{ opId: "op-1", payload: "payload-1" }]),
        }),
        db,
        blobs,
      );

      expect(getRes.status).toBe(401);
      expect(postRes.status).toBe(401);
    });

    it("refuses log access with an unknown token", async () => {
      const headers = { Authorization: "Bearer not-a-registered-token" };

      const getRes = await handle(new Request(`${BASE}/log?since=0`, { headers }), db, blobs);
      const postRes = await handle(
        new Request(`${BASE}/log`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify([{ opId: "op-1", payload: "payload-1" }]),
        }),
        db,
        blobs,
      );

      expect(getRes.status).toBe(401);
      expect(postRes.status).toBe(401);
    });
  });

  describe("POST /log and GET /log?since= — publish and pull", () => {
    it("accepts a publish and returns it on the next pull", async () => {
      const token = await registerReplica(db, "replica-a");
      const headers = { Authorization: `Bearer ${token}` };
      const op = { opId: "op-1", payload: JSON.stringify({ type: "event", id: "op-1" }) };

      const publishRes = await handle(
        new Request(`${BASE}/log`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify([op]),
        }),
        db,
        blobs,
      );
      expect(publishRes.status).toBe(200);

      const pullRes = await handle(new Request(`${BASE}/log?since=0`, { headers }), db, blobs);
      expect(pullRes.status).toBe(200);
      const rows = (await pullRes.json()) as { mark: number; payload: string }[];
      expect(rows).toEqual([{ mark: 1, payload: op.payload }]);
    });

    it("never interprets the payload", async () => {
      // Non-JSON bytes must still round-trip unchanged — the payload is
      // never parsed.
      const token = await registerReplica(db, "replica-a");
      const headers = { Authorization: `Bearer ${token}` };
      const notOperationJson = "this is not { valid json at all, and never will be";

      const publishRes = await handle(
        new Request(`${BASE}/log`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify([{ opId: "op-opaque", payload: notOperationJson }]),
        }),
        db,
        blobs,
      );
      expect(publishRes.status).toBe(200);

      const pullRes = await handle(new Request(`${BASE}/log?since=0`, { headers }), db, blobs);
      const rows = (await pullRes.json()) as { mark: number; payload: string }[];
      expect(rows).toEqual([{ mark: 1, payload: notOperationJson }]);
    });
  });

  describe("authorization on /erasures", () => {
    it("refuses erasure access without a token", async () => {
      const getRes = await handle(new Request(`${BASE}/erasures?since=0`), db, blobs);
      const postRes = await handle(
        new Request(`${BASE}/erasures`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ opIds: ["op-1"] }),
        }),
        db,
        blobs,
      );

      expect(getRes.status).toBe(401);
      expect(postRes.status).toBe(401);
      expect(db.erasedSince(0, 10)).toEqual([]);
    });

    it("refuses erasure access with an unknown token", async () => {
      const headers = { Authorization: "Bearer not-a-registered-token" };

      const getRes = await handle(new Request(`${BASE}/erasures?since=0`, { headers }), db, blobs);
      const postRes = await handle(
        new Request(`${BASE}/erasures`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify({ opIds: ["op-1"] }),
        }),
        db,
        blobs,
      );

      expect(getRes.status).toBe(401);
      expect(postRes.status).toBe(401);
      expect(db.erasedSince(0, 10)).toEqual([]);
    });
  });

  describe("POST /erasures and GET /erasures?since= — erasure and its tombstones", () => {
    it("drops the erased operations and reports how many were tombstoned", async () => {
      const token = await registerReplica(db, "replica-a");
      db.append("op-1", "payload-1");
      db.append("op-2", "payload-2");

      const res = await erase(db, token, ["op-1"]);

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ erased: 1, blobsRemoved: 0 });
      expect(db.since(0, 10)).toEqual([{ mark: 2, payload: "payload-2" }]);
    });

    it("reports nothing erased the second time the same ids are sent", async () => {
      const token = await registerReplica(db, "replica-a");
      db.append("op-1", "payload-1");

      const first = await erase(db, token, ["op-1"]);
      const second = await erase(db, token, ["op-1"]);

      expect(await first.json()).toEqual({ erased: 1, blobsRemoved: 0 });
      expect(await second.json()).toEqual({ erased: 0, blobsRemoved: 0 });
      expect(db.erasedSince(0, 10)).toEqual([{ mark: 1, opId: "op-1" }]);
    });

    it("does not take an erased operation back on a later publish", async () => {
      const token = await registerReplica(db, "replica-a");
      const headers = { Authorization: `Bearer ${token}` };
      const op = { opId: "op-1", payload: "payload-1" };

      await handle(
        new Request(`${BASE}/log`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify([op]),
        }),
        db,
        blobs,
      );
      await erase(db, token, [op.opId]);

      const repush = await handle(
        new Request(`${BASE}/log`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify([op]),
        }),
        db,
        blobs,
      );

      expect(repush.status).toBe(200);
      expect(await repush.json()).toEqual({ accepted: 0 });
      expect(db.since(0, 10)).toEqual([]);
    });

    it("refuses a body that is not an opIds list", async () => {
      const token = await registerReplica(db, "replica-a");
      const headers = { Authorization: `Bearer ${token}` };

      const bodies = ["not json at all", JSON.stringify({}), JSON.stringify({ opIds: [1, 2] })];
      const statuses = [];
      for (const body of bodies) {
        const res = await handle(
          new Request(`${BASE}/erasures`, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...headers },
            body,
          }),
          db,
          blobs,
        );
        statuses.push(res.status);
      }

      expect(statuses).toEqual([400, 400, 400]);
      expect(db.erasedSince(0, 10)).toEqual([]);
    });

    it("pages the tombstones and drains them the way the log drains", async () => {
      // PULL_LIMIT (500) bounds a page, so this is over two full pages.
      const token = await registerReplica(db, "replica-a");
      const opIds = Array.from({ length: 1200 }, (_, index) => `op-${index + 1}`);
      await erase(db, token, opIds);

      const firstPage = await handle(
        new Request(`${BASE}/erasures?since=0`, { headers: { Authorization: `Bearer ${token}` } }),
        db,
        blobs,
      );
      expect((await firstPage.json()) as readonly unknown[]).toHaveLength(500);

      const { marks, pages } = await drain(db, token, "/erasures");

      expect(marks).toHaveLength(opIds.length);
      expect(marks.at(-1)).toBe(opIds.length);
      // Three data pages (500 + 500 + 200) plus the empty page that ends the drain.
      expect(pages).toBe(4);
    });

    it("falls back to the first tombstone when since is not a number", async () => {
      const token = await registerReplica(db, "replica-a");
      await erase(db, token, ["op-1"]);

      const res = await handle(
        new Request(`${BASE}/erasures?since=not-a-number`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
        db,
        blobs,
      );

      expect(await res.json()).toEqual([{ mark: 1, opId: "op-1" }]);
    });
  });

  describe("GET /log?since= — paging over a log with erased rows", () => {
    it("drains past a hole in a log longer than one page", async () => {
      // A hole leaves a page short without it being the last one, and the drain
      // stops only on an empty page — so a short page must not end it.
      const token = await registerReplica(db, "replica-a");
      const total = 1200;
      for (let index = 1; index <= total; index++) db.append(`op-${index}`, `payload-${index}`);

      const erasedIds = Array.from({ length: 151 }, (_, index) => `op-${index + 300}`);
      expect(await (await erase(db, token, erasedIds)).json()).toEqual({
        erased: 151,
        blobsRemoved: 0,
      });

      const { marks, pages } = await drain(db, token, "/log");

      expect(marks).toHaveLength(total - erasedIds.length);
      expect(marks.at(0)).toBe(1);
      expect(marks.at(-1)).toBe(total);
      expect(marks).toEqual([...new Set(marks)]);
      expect(marks).not.toContain(300);
      // 500 + 500 + 49 rows, then the empty page that ends the drain.
      expect(pages).toBe(4);
    });
  });

  describe("GET /health", () => {
    it("answers without requiring a token", async () => {
      const res = await handle(new Request(`${BASE}/health`), db, blobs);

      expect(res.status).toBe(200);
    });
  });

  describe("revocation", () => {
    function pull(token: string): Promise<Response> {
      return handle(
        new Request(`${BASE}/log?since=0`, { headers: { Authorization: `Bearer ${token}` } }),
        db,
        blobs,
      );
    }

    function revoke(token: string, replicaId: unknown): Promise<Response> {
      return handle(
        new Request(`${BASE}/revocations`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ replicaId }),
        }),
        db,
        blobs,
      );
    }

    /** Two registered devices: the first admits the second with a grant. */
    async function twoDevices(): Promise<{ a: string; b: string }> {
      const a = await registerReplica(db, "replica-a");
      const grant = await createAdmission(db, a);
      const res = await joinReplica(db, "replica-b", grant);
      const body = (await res.json()) as { token: string };
      return { a, b: body.token };
    }

    it("answers a revoked device 403 revoked, and an unknown token 401", async () => {
      const { a, b } = await twoDevices();

      expect((await revoke(a, "replica-b")).status).toBe(200);

      const revoked = await pull(b);
      expect(revoked.status).toBe(403);
      expect(await revoked.json()).toEqual({ error: "revoked" });

      // The two must not look alike: a wipe on a plain 401 would also fire the
      // day this mediador's database is replaced, taking unsynced work with it.
      const unknown = await pull("jamais-emitido");
      expect(unknown.status).toBe(401);
      expect(await unknown.json()).toEqual({ error: "unauthorized" });
    });

    it("stops a revoked device publishing as well as reading", async () => {
      const { a, b } = await twoDevices();
      await revoke(a, "replica-b");

      const res = await handle(
        new Request(`${BASE}/log`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${b}` },
          body: JSON.stringify([{ opId: "op-1", payload: "selado" }]),
        }),
        db,
        blobs,
      );

      expect(res.status).toBe(403);
      expect(db.since(0, 10)).toEqual([]);
    });

    it("refuses a device revoking itself, which would leave nobody able to revoke", async () => {
      const { a } = await twoDevices();

      const res = await revoke(a, "replica-a");

      expect(res.status).toBe(409);
      expect(db.replicaForToken(hashOf(a))).toEqual({ replicaId: "replica-a", revoked: false });
    });

    it("needs a replicaId to revoke", async () => {
      const { a } = await twoDevices();

      expect((await revoke(a, undefined)).status).toBe(400);
      expect((await revoke(a, "")).status).toBe(400);
    });

    it("lists the devices for an authorized caller and nobody else", async () => {
      const { a } = await twoDevices();
      await revoke(a, "replica-b");

      const res = await handle(
        new Request(`${BASE}/replicas`, { headers: { Authorization: `Bearer ${a}` } }),
        db,
        blobs,
      );
      const listed = (await res.json()) as { replicaId: string; revokedAt?: number }[];

      expect(res.status).toBe(200);
      expect(listed.map((r) => r.replicaId)).toEqual(["replica-a", "replica-b"]);
      expect(listed[1]?.revokedAt).toBeGreaterThan(0);
      // No token, no device list: it names every device in the workspace.
      expect((await handle(new Request(`${BASE}/replicas`), db, blobs)).status).toBe(401);
    });

    it("carries CORS headers on a refusal, or a browser reads it as a network failure", async () => {
      const { a, b } = await twoDevices();
      await revoke(a, "replica-b");

      const res = await pull(b);

      expect(res.headers.get("Access-Control-Allow-Origin")).toBeTruthy();
    });
  });

  describe("POST /blobs/:name and GET /blobs/:name — photographs", () => {
    const PHOTO = new TextEncoder().encode("sealed photograph bytes");
    const NAME = createHash("sha256").update(PHOTO).digest("hex");

    function store(token: string, name: string, bytes: Uint8Array): Promise<Response> {
      return handle(
        new Request(`${BASE}/blobs/${name}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          // Copied so the body is backed by an ArrayBuffer of its own, which is
          // the only typed array a Request will take.
          body: new Uint8Array(bytes),
        }),
        db,
        blobs,
      );
    }

    function fetchBlob(token: string | undefined, name: string): Promise<Response> {
      return handle(
        new Request(`${BASE}/blobs/${name}`, {
          headers: token === undefined ? {} : { Authorization: `Bearer ${token}` },
        }),
        db,
        blobs,
      );
    }

    async function secondDevice(first: string): Promise<string> {
      const grant = await createAdmission(db, first);
      const res = await joinReplica(db, "replica-b", grant);
      return ((await res.json()) as { token: string }).token;
    }

    it("carries a photograph from the device that took it to another device", async () => {
      const a = await registerReplica(db, "replica-a");
      const b = await secondDevice(a);

      expect((await store(a, NAME, PHOTO)).status).toBe(201);

      const res = await fetchBlob(b, NAME);
      expect(res.status).toBe(200);
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(PHOTO);
      // Sealed bytes, never an image a browser should try to render.
      expect(res.headers.get("Content-Type")).toBe("application/octet-stream");
    });

    it("refuses a photograph that does not hash to the name it was sent under", async () => {
      const a = await registerReplica(db, "replica-a");

      const res = await store(a, NAME, new TextEncoder().encode("different bytes"));

      expect(res.status).toBe(400);
      expect((await fetchBlob(a, NAME)).status).toBe(404);
    });

    it("hands a photograph to nobody without a token", async () => {
      const a = await registerReplica(db, "replica-a");
      await store(a, NAME, PHOTO);

      expect((await fetchBlob(undefined, NAME)).status).toBe(401);
      expect((await store("not-a-token", NAME, PHOTO)).status).toBe(401);
    });

    it("refuses a photograph past the cap rather than filling the volume", async () => {
      const a = await registerReplica(db, "replica-a");
      const huge = new Uint8Array(MAX_BLOB_BYTES + 1);
      const name = createHash("sha256").update(huge).digest("hex");

      // One megabyte, with the phone aiming for a few hundred KB. The volume
      // is 1 GB, so this is what keeps a few thousand photographs fitting.
      expect(MAX_BLOB_BYTES).toBe(1024 * 1024);
      expect((await store(a, name, huge)).status).toBe(413);
      expect((await fetchBlob(a, name)).status).toBe(404);
    });

    it("is not a route at all for a name that is not a hash", async () => {
      const a = await registerReplica(db, "replica-a");

      // Percent-encoded, or `new URL` would resolve the traversal away before
      // the router ever saw it.
      expect((await fetchBlob(a, "%2e%2e%2fetc%2fpasswd")).status).toBe(404);
      expect((await fetchBlob(a, "short")).status).toBe(404);
      expect((await fetchBlob(a, NAME.toUpperCase())).status).toBe(404);
    });

    it("answers 404 for a photograph it never received", async () => {
      const a = await registerReplica(db, "replica-a");

      expect((await fetchBlob(a, NAME)).status).toBe(404);
    });

    it("names which photographs it is missing, so a device knows what to send", async () => {
      const a = await registerReplica(db, "replica-a");
      await store(a, NAME, PHOTO);
      const absent = createHash("sha256").update("never uploaded").digest("hex");

      const res = await handle(
        new Request(`${BASE}/blobs/missing`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${a}` },
          body: JSON.stringify({ names: [NAME, absent, absent] }),
        }),
        db,
        blobs,
      );

      expect(res.status).toBe(200);
      // Asked twice, answered once: the reply is a set to work through.
      expect(await res.json()).toEqual({ missing: [absent] });
    });

    it("tells nobody what it is missing without a token", async () => {
      const res = await handle(
        new Request(`${BASE}/blobs/missing`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ names: [NAME] }),
        }),
        db,
        blobs,
      );

      expect(res.status).toBe(401);
    });

    it("removes the photographs an erasure names, not only the operations", async () => {
      const a = await registerReplica(db, "replica-a");
      await store(a, NAME, PHOTO);

      const res = await handle(
        new Request(`${BASE}/erasures`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${a}` },
          body: JSON.stringify({ opIds: [], blobNames: [NAME] }),
        }),
        db,
        blobs,
      );

      expect(await res.json()).toEqual({ erased: 0, blobsRemoved: 1 });
      expect((await fetchBlob(a, NAME)).status).toBe(404);
    });
  });
});
