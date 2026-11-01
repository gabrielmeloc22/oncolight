import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "./db.js";

/** Storage never interprets a payload; rows come back by `mark` — arrival
 * order, not a causal order. */

describe("openDb", () => {
  describe("startup", () => {
    const dirs: string[] = [];

    afterEach(() => {
      for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    });

    it("turns on WAL journal mode, not the default that blocks readers during a write", () => {
      // ":memory:" has no journal; a real file on disk is needed to observe WAL.
      const dir = mkdtempSync(join(tmpdir(), "oncolight-mediador-"));
      dirs.push(dir);
      const dbPath = join(dir, "oncolight.db");

      openDb(dbPath);

      const raw = new Database(dbPath);
      expect(raw.pragma("journal_mode", { simple: true })).toBe("wal");
      raw.close();
    });

    it("still has the log, the replicas and the grants after a reopen", async () => {
      // Every other test runs on ":memory:", where a table that never reaches disk
      // behaves identically. Only a reopen can tell a durable table from a temporary one.
      const dir = mkdtempSync(join(tmpdir(), "oncolight-mediador-"));
      dirs.push(dir);
      const dbPath = join(dir, "oncolight.db");

      const first = openDb(dbPath);
      first.append("op-1", "carga-1");
      first.registerReplica("replica-a", "hash-a");
      first.createGrant("grant-hash", Date.now() + 600_000);

      const reopened = openDb(dbPath);

      expect(reopened.since(0, 10)).toEqual([{ mark: 1, payload: "carga-1" }]);
      expect(reopened.replicaForToken("hash-a")).toBe("replica-a");
      expect(reopened.redeemGrant("grant-hash", Date.now()).ok).toBe(true);
    });

    it("still refuses an erased operation id after a reopen", () => {
      const dir = mkdtempSync(join(tmpdir(), "oncolight-mediador-"));
      dirs.push(dir);
      const dbPath = join(dir, "oncolight.db");

      const first = openDb(dbPath);
      first.append("op-1", "carga-1");
      first.append("op-2", "carga-2");
      first.erase(["op-1"]);

      const reopened = openDb(dbPath);

      expect(reopened.erasedSince(0, 10)).toEqual([{ mark: 1, opId: "op-1" }]);
      expect(reopened.append("op-1", "carga-1").inserted).toBe(false);
      expect(reopened.since(0, 10)).toEqual([{ mark: 2, payload: "carga-2" }]);
    });

    it("creates the database file at the given path", () => {
      const dir = mkdtempSync(join(tmpdir(), "oncolight-mediador-"));
      dirs.push(dir);
      const dbPath = join(dir, "oncolight.db");

      openDb(dbPath);

      expect(existsSync(dbPath)).toBe(true);
    });
  });

  describe("append / since — the opaque, append-only log", () => {
    it("assigns a monotonically increasing mark", () => {
      const db = openDb(":memory:");

      db.append("op-1", "payload-1");
      db.append("op-2", "payload-2");
      db.append("op-3", "payload-3");

      const rows = db.since(0, 10);

      expect(rows.map((row) => row.mark)).toEqual([1, 2, 3]);
    });

    it("republishing the same operation id does not duplicate it", () => {
      const db = openDb(":memory:");

      const first = db.append("op-1", "payload-1");
      const second = db.append("op-1", "payload-1");

      expect(first.inserted).toBe(true);
      expect(second.inserted).toBe(false);
      expect(db.since(0, 10)).toEqual([{ mark: 1, payload: "payload-1" }]);
    });

    it("refuses a repeated operation id even if the payload sent along with it differs", () => {
      const db = openDb(":memory:");

      db.append("op-1", "payload-1");
      const second = db.append("op-1", "a-different-payload");

      expect(second.inserted).toBe(false);
      expect(db.since(0, 10)).toEqual([{ mark: 1, payload: "payload-1" }]);
    });

    it("returns only what is above the mark", () => {
      const db = openDb(":memory:");

      db.append("op-1", "payload-1");
      db.append("op-2", "payload-2");
      db.append("op-3", "payload-3");

      const rows = db.since(1, 10);

      expect(rows).toEqual([
        { mark: 2, payload: "payload-2" },
        { mark: 3, payload: "payload-3" },
      ]);
    });

    it("caps how many rows come back at the given limit", () => {
      const db = openDb(":memory:");

      for (const opId of ["op-1", "op-2", "op-3", "op-4", "op-5"]) {
        db.append(opId, `payload-${opId}`);
      }

      const rows = db.since(0, 2);

      expect(rows.map((row) => row.mark)).toEqual([1, 2]);
    });

    it("returns nothing above the current mark", () => {
      const db = openDb(":memory:");

      db.append("op-1", "payload-1");

      expect(db.since(1, 10)).toEqual([]);
    });
  });

  describe("erase / erasedSince — administrative erasure", () => {
    it("removes the erased rows from the log and leaves the rest where they were", () => {
      const db = openDb(":memory:");
      db.append("op-1", "payload-1");
      db.append("op-2", "payload-2");
      db.append("op-3", "payload-3");

      expect(db.erase(["op-2"])).toEqual({ erased: 1 });

      expect(db.since(0, 10)).toEqual([
        { mark: 1, payload: "payload-1" },
        { mark: 3, payload: "payload-3" },
      ]);
    });

    it("refuses to take an erased operation id back into the log", () => {
      const db = openDb(":memory:");
      db.append("op-1", "payload-1");
      db.erase(["op-1"]);

      const repush = db.append("op-1", "payload-1");

      expect(repush.inserted).toBe(false);
      expect(db.since(0, 10)).toEqual([]);
    });

    it("refuses an erased id whatever payload is sent with it", () => {
      const db = openDb(":memory:");
      db.append("op-1", "payload-1");
      db.erase(["op-1"]);

      expect(db.append("op-1", "a-different-payload").inserted).toBe(false);
      expect(db.since(0, 10)).toEqual([]);
    });

    it("records nothing the second time the same ids are erased", () => {
      const db = openDb(":memory:");
      db.append("op-1", "payload-1");

      const first = db.erase(["op-1"]);
      const second = db.erase(["op-1"]);

      expect(first).toEqual({ erased: 1 });
      expect(second).toEqual({ erased: 0 });
      expect(db.erasedSince(0, 10)).toEqual([{ mark: 1, opId: "op-1" }]);
    });

    it("tombstones an id that never reached the log, so a later push of it is refused", () => {
      const db = openDb(":memory:");

      expect(db.erase(["op-1"])).toEqual({ erased: 1 });

      expect(db.append("op-1", "payload-1").inserted).toBe(false);
    });

    it("assigns a monotonically increasing mark to each tombstone", () => {
      const db = openDb(":memory:");

      db.erase(["op-1", "op-2"]);
      db.erase(["op-3"]);

      expect(db.erasedSince(0, 10)).toEqual([
        { mark: 1, opId: "op-1" },
        { mark: 2, opId: "op-2" },
        { mark: 3, opId: "op-3" },
      ]);
    });

    it("returns only the tombstones above the mark, capped at the limit", () => {
      const db = openDb(":memory:");
      db.erase(["op-1", "op-2", "op-3", "op-4"]);

      expect(db.erasedSince(1, 2)).toEqual([
        { mark: 2, opId: "op-2" },
        { mark: 3, opId: "op-3" },
      ]);
    });

    it("returns nothing above the current tombstone mark", () => {
      const db = openDb(":memory:");
      db.erase(["op-1"]);

      expect(db.erasedSince(1, 10)).toEqual([]);
    });
  });

  describe("registerReplica / replicaCount / replicaForToken — derived lockdown", () => {
    it("starts with no replica registered", () => {
      const db = openDb(":memory:");

      expect(db.replicaCount()).toBe(0);
    });

    it("registers the first replica and refuses the second", () => {
      const db = openDb(":memory:");

      const first = db.registerReplica("replica-a", "hash-a");
      const second = db.registerReplica("replica-b", "hash-b");

      expect(first.ok).toBe(true);
      expect(second.ok).toBe(false);
      expect(db.replicaCount()).toBe(1);
    });

    it("looks up the registered replica by its token hash", () => {
      const db = openDb(":memory:");

      db.registerReplica("replica-a", "hash-a");

      expect(db.replicaForToken("hash-a")).toBe("replica-a");
    });

    it("returns undefined for a token hash that was never registered", () => {
      const db = openDb(":memory:");

      db.registerReplica("replica-a", "hash-a");

      expect(db.replicaForToken("unknown-hash")).toBeUndefined();
    });
  });

  describe("registerReplica — admitted by grant", () => {
    it("registers an additional replica when admitted by grant, despite an existing one", () => {
      const db = openDb(":memory:");

      db.registerReplica("replica-a", "hash-a");
      const second = db.registerReplica("replica-b", "hash-b", true);

      expect(second.ok).toBe(true);
      expect(db.replicaCount()).toBe(2);
    });
  });

  describe("createGrant / redeemGrant — one-time admission", () => {
    it("redeems a freshly created, unexpired grant", () => {
      const db = openDb(":memory:");
      db.createGrant("h", Date.now() + 600_000);

      expect(db.redeemGrant("h", Date.now()).ok).toBe(true);
    });

    it("refuses a grant already used", () => {
      const db = openDb(":memory:");
      db.createGrant("h", Date.now() + 600_000);
      db.redeemGrant("h", Date.now());

      expect(db.redeemGrant("h", Date.now()).ok).toBe(false);
    });

    it("refuses a grant past its expiry", () => {
      const db = openDb(":memory:");
      db.createGrant("h", Date.now() - 1);

      expect(db.redeemGrant("h", Date.now()).ok).toBe(false);
    });

    it("refuses a grant that was never issued", () => {
      expect(openDb(":memory:").redeemGrant("forged", Date.now()).ok).toBe(false);
    });
  });

  describe("allowReopen — the ONCOLIGHT_REOPEN_SIGNUP escape hatch", () => {
    it("refuses a second replica exactly as before when allowReopen is left unset", () => {
      const db = openDb(":memory:");

      db.registerReplica("replica-a", "hash-a");
      const second = db.registerReplica("replica-b", "hash-b");

      expect(second.ok).toBe(false);
      expect(db.replicaCount()).toBe(1);
    });

    it("admits a further replica when opened with allowReopen, despite an existing one", () => {
      const db = openDb(":memory:", { allowReopen: true });

      db.registerReplica("replica-a", "hash-a");
      const second = db.registerReplica("replica-b", "hash-b");

      expect(second.ok).toBe(true);
      expect(db.replicaCount()).toBe(2);
    });

    it("keeps admitting replicas: allowReopen lifts the limit, it does not raise it", () => {
      const db = openDb(":memory:", { allowReopen: true });

      for (const id of ["a", "b", "c", "d", "e"]) {
        expect(db.registerReplica(`replica-${id}`, `hash-${id}`).ok).toBe(true);
      }

      expect(db.replicaCount()).toBe(5);
    });

    it("registers a first replica normally when opened with allowReopen and none exist yet", () => {
      const db = openDb(":memory:", { allowReopen: true });

      const first = db.registerReplica("replica-a", "hash-a");

      expect(first.ok).toBe(true);
      expect(db.replicaCount()).toBe(1);
    });
  });
});
