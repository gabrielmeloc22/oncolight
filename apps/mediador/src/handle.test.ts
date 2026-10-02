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
      expect(db.replicaForToken(hashOf(body.token))).toBe("replica-a");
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
      expect(db.replicaForToken(hashOf(body.token))).toBe("replica-b");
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

  describe("GET /health", () => {
    it("answers without requiring a token", async () => {
      const res = await handle(new Request(`${BASE}/health`), db);

      expect(res.status).toBe(200);
    });
  });
});
