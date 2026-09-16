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

    it("refuses a second replica with 409", async () => {
      await registerReplica(db, "replica-a");

      const res = await handle(
        new Request(`${BASE}/replicas`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ replicaId: "replica-b" }),
        }),
        db,
      );

      expect(res.status).toBe(409);
      expect(db.replicaCount()).toBe(1);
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
