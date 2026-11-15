import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { type Db, openDb } from "./db.js";
import { handle } from "./handle.js";

const BASE = "https://mediador.local";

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
  );
}

async function createAdmission(db: Db, token: string): Promise<string> {
  const res = await handle(
    new Request(`${BASE}/admissions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    }),
    db,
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
    const res = await handle(new Request(`${BASE}${path}?since=${since}`, { headers }), db);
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
      const res = await handle(new Request(`${BASE}/admissions`, { method: "POST" }), db);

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
      const getRes = await handle(new Request(`${BASE}/log?since=0`), db);
      const postRes = await handle(
        new Request(`${BASE}/log`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify([{ opId: "op-1", payload: "payload-1" }]),
        }),
        db,
      );

      expect(getRes.status).toBe(401);
      expect(postRes.status).toBe(401);
    });

    it("refuses log access with an unknown token", async () => {
      const headers = { Authorization: "Bearer not-a-registered-token" };

      const getRes = await handle(new Request(`${BASE}/log?since=0`, { headers }), db);
      const postRes = await handle(
        new Request(`${BASE}/log`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify([{ opId: "op-1", payload: "payload-1" }]),
        }),
        db,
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
      );
      expect(publishRes.status).toBe(200);

      const pullRes = await handle(new Request(`${BASE}/log?since=0`, { headers }), db);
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
      );
      expect(publishRes.status).toBe(200);

      const pullRes = await handle(new Request(`${BASE}/log?since=0`, { headers }), db);
      const rows = (await pullRes.json()) as { mark: number; payload: string }[];
      expect(rows).toEqual([{ mark: 1, payload: notOperationJson }]);
    });
  });

  describe("authorization on /erasures", () => {
    it("refuses erasure access without a token", async () => {
      const getRes = await handle(new Request(`${BASE}/erasures?since=0`), db);
      const postRes = await handle(
        new Request(`${BASE}/erasures`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ opIds: ["op-1"] }),
        }),
        db,
      );

      expect(getRes.status).toBe(401);
      expect(postRes.status).toBe(401);
      expect(db.erasedSince(0, 10)).toEqual([]);
    });

    it("refuses erasure access with an unknown token", async () => {
      const headers = { Authorization: "Bearer not-a-registered-token" };

      const getRes = await handle(new Request(`${BASE}/erasures?since=0`, { headers }), db);
      const postRes = await handle(
        new Request(`${BASE}/erasures`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify({ opIds: ["op-1"] }),
        }),
        db,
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
      expect(await res.json()).toEqual({ erased: 1 });
      expect(db.since(0, 10)).toEqual([{ mark: 2, payload: "payload-2" }]);
    });

    it("reports nothing erased the second time the same ids are sent", async () => {
      const token = await registerReplica(db, "replica-a");
      db.append("op-1", "payload-1");

      const first = await erase(db, token, ["op-1"]);
      const second = await erase(db, token, ["op-1"]);

      expect(await first.json()).toEqual({ erased: 1 });
      expect(await second.json()).toEqual({ erased: 0 });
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
      );
      await erase(db, token, [op.opId]);

      const repush = await handle(
        new Request(`${BASE}/log`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify([op]),
        }),
        db,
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
      expect(await (await erase(db, token, erasedIds)).json()).toEqual({ erased: 151 });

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
      const res = await handle(new Request(`${BASE}/health`), db);

      expect(res.status).toBe(200);
    });
  });

  describe("revocation", () => {
    function pull(token: string): Promise<Response> {
      return handle(
        new Request(`${BASE}/log?since=0`, { headers: { Authorization: `Bearer ${token}` } }),
        db,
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
      );
      const listed = (await res.json()) as { replicaId: string; revokedAt?: number }[];

      expect(res.status).toBe(200);
      expect(listed.map((r) => r.replicaId)).toEqual(["replica-a", "replica-b"]);
      expect(listed[1]?.revokedAt).toBeGreaterThan(0);
      // No token, no device list: it names every device in the workspace.
      expect((await handle(new Request(`${BASE}/replicas`), db)).status).toBe(401);
    });

    it("carries CORS headers on a refusal, or a browser reads it as a network failure", async () => {
      const { a, b } = await twoDevices();
      await revoke(a, "replica-b");

      const res = await pull(b);

      expect(res.headers.get("Access-Control-Allow-Origin")).toBeTruthy();
    });
  });
});
