import { createEngine, event, memoryStore } from "@multi-class-crdt/engine";
import { createPatient, schemaOncoLight } from "@multi-class-crdt/schema-oncolight";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { blobHashes, clearDrafts, getBlob, putBlob } from "../drafts/store.js";
import { createPhotoSync } from "./sync.js";

type Engine = Awaited<ReturnType<typeof createEngine>>;

const BASE = "https://mediador.local";

beforeEach(async () => {
  await clearDrafts();
});

async function engineWithPhotos(...names: readonly string[]): Promise<Engine> {
  const e = await createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: "ana" as never,
    replica: "a" as never,
  });
  await e.record.commit(createPatient("p1", { name: "Ana Beatriz" }));
  await e.record.commit(
    names.map((contentHash, index) =>
      event({ kind: "photo", id: `ph${index}` }, "p1", { session: "s1", contentHash }),
    ),
  );
  return e;
}

/** Sealed bytes, the way they are stored: the hash is of the sealed form. */
async function held(text: string): Promise<string> {
  return putBlob(new Blob([new TextEncoder().encode(text)]));
}

async function hashOf(text: string): Promise<string> {
  const name = await held(text);
  await clearDrafts();
  return name;
}

function syncWith(e: Engine, fetchMock: ReturnType<typeof vi.fn>) {
  return createPhotoSync({
    record: e.record,
    token: "tok",
    baseUrl: BASE,
    fetch: fetchMock as unknown as typeof globalThis.fetch,
  });
}

/** Answers the missing list, then whatever each blob request should get. */
function mediador(
  missing: readonly string[],
  onBlob?: (name: string, init?: RequestInit) => Response,
) {
  return vi.fn().mockImplementation((url: string, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === "/blobs/missing") {
      return Promise.resolve(new Response(JSON.stringify({ missing }), { status: 200 }));
    }
    const name = path.slice("/blobs/".length);
    return Promise.resolve(onBlob?.(name, init) ?? new Response(null, { status: 404 }));
  });
}

describe("createPhotoSync.run", () => {
  it("sends a photograph this device holds and the mediador does not", async () => {
    const name = await held("sealed photograph");
    const e = await engineWithPhotos(name);
    const sent: string[] = [];
    const fetchMock = mediador([name], (uploaded) => {
      sent.push(uploaded);
      return new Response(JSON.stringify({ stored: true }), { status: 201 });
    });

    const result = await syncWith(e, fetchMock).run();

    expect(sent).toEqual([name]);
    expect(result).toEqual({ sent: 1, waiting: 0 });
  });

  it("sends nothing the mediador already carries", async () => {
    const name = await held("sealed photograph");
    const e = await engineWithPhotos(name);
    const fetchMock = mediador([]);

    const result = await syncWith(e, fetchMock).run();

    expect(result.sent).toBe(0);
    // One request, to ask. Nothing else was worth doing.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fetches nothing it is not being asked to show, however many the record names", async () => {
    const first = await hashOf("one the mediador holds");
    const second = await hashOf("another the mediador holds");
    const e = await engineWithPhotos(first, second);
    const fetchMock = mediador(
      [],
      () => new Response(new TextEncoder().encode("one the mediador holds"), { status: 200 }),
    );

    const result = await syncWith(e, fetchMock).run();

    // The record names two this device lacks, and a pass still costs one request.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ sent: 0, waiting: 0 });
    expect(await blobHashes()).not.toContain(first);
  });

  it("waits for one nobody has uploaded yet, rather than reporting a failure", async () => {
    const name = await hashOf("not yet uploaded anywhere");
    const e = await engineWithPhotos(name);
    const fetchMock = mediador([name]);

    const result = await syncWith(e, fetchMock).run();

    expect(result).toEqual({ sent: 0, waiting: 1 });
    // Asked, and nothing more: it is not here to send and not there to fetch.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("carries on when one upload fails, since the rest are still worth sending", async () => {
    const first = await held("the first photograph");
    const second = await held("the second photograph");
    const e = await engineWithPhotos(first, second);
    const fetchMock = mediador([first, second], (name) => {
      if (name === first) throw new Error("the connection dropped");
      return new Response(JSON.stringify({ stored: true }), { status: 201 });
    });

    const result = await syncWith(e, fetchMock).run();

    expect(result.sent).toBe(1);
  });

  it("asks nothing of the mediador when the record names no photograph", async () => {
    const e = await engineWithPhotos();
    const fetchMock = mediador([]);

    const result = await syncWith(e, fetchMock).run();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toEqual({ sent: 0, waiting: 0 });
  });
});

describe("createPhotoSync.pull", () => {
  it("fetches the one photograph it was asked for", async () => {
    const bytes = new TextEncoder().encode("taken on the other phone");
    const name = await hashOf("taken on the other phone");
    const e = await engineWithPhotos(name);
    const fetchMock = mediador([], () => new Response(bytes, { status: 200 }));

    expect(await syncWith(e, fetchMock).pull(name)).toBe(true);

    const stored = await getBlob(name);
    expect(new TextDecoder().decode(await (stored as Blob).arrayBuffer())).toBe(
      "taken on the other phone",
    );
  });

  it("asks for nothing when the photograph is already here", async () => {
    const name = await held("already on this device");
    const e = await engineWithPhotos(name);
    const fetchMock = mediador([]);

    expect(await syncWith(e, fetchMock).pull(name)).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses bytes that are not the photograph that was asked for", async () => {
    const name = await hashOf("the photograph that was promised");
    const e = await engineWithPhotos(name);
    const fetchMock = mediador(
      [],
      () => new Response(new TextEncoder().encode("something else"), { status: 200 }),
    );

    expect(await syncWith(e, fetchMock).pull(name)).toBe(false);
    expect(await getBlob(name)).toBeUndefined();
  });

  it("answers no when the mediador does not have it either", async () => {
    const name = await hashOf("nobody uploaded this one");
    const e = await engineWithPhotos(name);
    const fetchMock = mediador([name]);

    expect(await syncWith(e, fetchMock).pull(name)).toBe(false);
  });

  it("answers no when fetching throws, rather than failing the screen that asked", async () => {
    const name = await hashOf("the connection will drop");
    const e = await engineWithPhotos(name);
    const fetchMock = mediador([], () => {
      throw new Error("the connection dropped");
    });

    expect(await syncWith(e, fetchMock).pull(name)).toBe(false);
  });
});
