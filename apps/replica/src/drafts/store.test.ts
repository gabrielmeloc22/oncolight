import Dexie from "dexie";
import { describe, expect, it } from "vitest";
import { discardDraft, draftKey, getBlob, putBlob, readDraft, writeDraft } from "./store.js";

// Same database name store.ts uses internally — an independent connection to test the storage layer itself.
const DB_NAME = "oncolight-drafts";

function rawDb() {
  const db = new Dexie(DB_NAME);
  db.version(1).stores({ drafts: "key", blobs: "hash" });
  return db;
}

describe("draftKey", () => {
  it("draft keys separate a new session from an edit of an existing one", () => {
    expect(draftKey("p1")).not.toBe(draftKey("p1", "s1"));
  });
});

describe("drafts", () => {
  it("a draft survives a fresh store instance", async () => {
    const key = draftKey("p-fresh");
    await writeDraft(key, { note: "half-filled form" });

    // A brand-new connection sees it: real IndexedDB persistence, not an in-memory cache.
    const row = await rawDb().table("drafts").get(key);
    expect(row?.value).toEqual({ note: "half-filled form" });
  });

  it("discarding a draft removes it", async () => {
    const key = draftKey("p-discard");
    await writeDraft(key, { note: "temporary" });
    await discardDraft(key);
    expect(await readDraft(key)).toBeUndefined();
  });
});

describe("blobs", () => {
  it("blobs are addressed by content: the same bytes yield the same hash", async () => {
    const a = await putBlob(new Blob(["same content"]));
    const b = await putBlob(new Blob(["same content"]));
    expect(a).toBe(b);
  });

  it("storing the same blob twice does not duplicate it", async () => {
    const bytes = new Blob(["dedup me"]);
    await putBlob(bytes);
    const before = await rawDb().table("blobs").count();
    await putBlob(bytes);
    const after = await rawDb().table("blobs").count();
    expect(after).toBe(before);
  });

  it("stores and retrieves the bytes back by hash", async () => {
    const hash = await putBlob(new Blob(["retrieve me"]));
    const retrieved = await getBlob(hash);
    expect(await retrieved?.text()).toBe("retrieve me");
  });

  it("an unknown hash has no blob", async () => {
    expect(await getBlob("not-a-real-hash")).toBeUndefined();
  });
});
