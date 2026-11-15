import type { Divergence, Op } from "@multi-class-crdt/engine";
import { describe, expect, it, vi } from "vitest";
import {
  type CursorStore,
  createExchange,
  type ImportResult,
  PullInterruptedError,
  RevokedError,
  type VersionVector,
} from "./exchange.js";

function fakeOp(
  id: string,
  replica: string,
  seq: number,
  payload: Readonly<Record<string, unknown>> = {},
): Op {
  return {
    type: "event",
    id: id as never,
    entity: { kind: "test", id: "e1" },
    scope: "e1",
    payload,
    actor: replica as never,
    replica: replica as never,
    vv: { [replica]: seq },
    at: 0,
  };
}

/** Most tests don't care what crosses the wire, only that something does; this round-trips untouched. */
async function jsonSeal(op: Op): Promise<string> {
  return JSON.stringify(op);
}

async function jsonOpen(payload: string): Promise<Op | { readonly unreadable: true }> {
  try {
    return JSON.parse(payload) as Op;
  } catch {
    return { unreadable: true };
  }
}

function joinVV(a: VersionVector, b: VersionVector): VersionVector {
  const out: Record<string, number> = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = Math.max(out[k] ?? 0, v);
  return out;
}

/** A minimal double for `Engine["replication"]`, mirroring its filtering/dedup rules. */
function fakeReplication(initial: readonly Op[], divergencesPerImport: readonly Divergence[] = []) {
  let ops = [...initial];
  let vv = ops.reduce((acc, o) => joinVV(acc, o.vv), {} as VersionVector);
  const importCalls: Op[][] = [];

  return {
    importCalls,
    ops: () => ops,
    /** A local commit landing directly in the log, never through `import()`. */
    commitLocally(op: Op): void {
      ops = [...ops, op];
      vv = joinVV(vv, op.vv);
    },
    port: {
      export(known: VersionVector): readonly Op[] {
        return ops.filter((o) => (known[o.replica] ?? 0) < (o.vv[o.replica] ?? 0));
      },
      async import(incoming: readonly Op[]): Promise<ImportResult> {
        importCalls.push([...incoming]);
        const seen = new Set(ops.map((o) => o.id));
        const newOps = incoming.filter((o) => {
          if (seen.has(o.id)) return false;
          seen.add(o.id);
          return true;
        });
        ops = [...ops, ...newOps];
        vv = ops.reduce((acc, o) => joinVV(acc, o.vv), {} as VersionVector);
        return {
          applied: newOps.length,
          duplicates: incoming.length - newOps.length,
          // A whole-log snapshot, not a per-call delta.
          gaps: { totalOps: ops.length },
          divergences: newOps.length > 0 ? divergencesPerImport : [],
        };
      },
      vv: () => vv,
      /** Mirrors the engine: the version vector keeps what was removed. */
      async remove(ids: readonly Op["id"][]): Promise<number> {
        const dropping = new Set<string>(ids);
        const held = ops.filter((o) => dropping.has(o.id)).length;
        ops = ops.filter((o) => !dropping.has(o.id));
        return held;
      },
      // Unused by `createExchange`; carried only to type-check as `Engine["replication"]`.
      divergences: () => [],
      subscribe: () => () => {},
    },
  };
}

/** `lastTombstoneMark` defaults, so a test that doesn't care about erasures need not name it. */
function memoryCursors(initial: {
  lastPublishedVV: VersionVector;
  lastMark: number;
  lastTombstoneMark?: number;
}): CursorStore {
  let state = { lastTombstoneMark: 0, ...initial };
  return {
    async read() {
      return state;
    },
    async write(next) {
      state = next;
    },
  };
}

/**
 * Answers the erasure drain with an empty page, leaving everything else to
 * `inner`. A test about the log keeps asserting on `inner`'s calls alone.
 */
function withEmptyErasures(inner: ReturnType<typeof vi.fn>): typeof globalThis.fetch {
  return ((url: string, init?: RequestInit) =>
    String(url).includes("/erasures")
      ? Promise.resolve(okResponse([]))
      : inner(url, init)) as unknown as typeof globalThis.fetch;
}

function okResponse(body: unknown = {}): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  } as Response;
}

describe("createExchange", () => {
  it("publishes only what the cursor says was not published", async () => {
    const engine = fakeReplication([
      fakeOp("1", "a", 1),
      fakeOp("2", "a", 2),
      fakeOp("3", "a", 3),
      fakeOp("4", "a", 4),
      fakeOp("5", "a", 5),
    ]);
    const cursors = memoryCursors({ lastPublishedVV: { a: 2 }, lastMark: 0 });
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    const exchange = createExchange({
      replication: engine.port,
      cursors,
      token: "tok",
      baseUrl: "https://mediador.local",
      seal: jsonSeal,
      open: jsonOpen,
      fetch: withEmptyErasures(fetchMock),
    });

    const result = await exchange.publish();

    expect(result).toEqual({ published: 3 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://mediador.local/log");
    expect(init.method).toBe("POST");
    const sent = JSON.parse(init.body as string) as { opId: string }[];
    expect(sent.map((item) => item.opId).sort()).toEqual(["3", "4", "5"]);
  });

  it("publishes exactly what seal returned, never the operation itself", async () => {
    const op = fakeOp("1", "a", 1, { note: "patient-1 only seal is allowed to see this" });
    const engine = fakeReplication([op]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    const seal = vi.fn(async (sealed: Op) => `sealed:${sealed.id}`);
    const exchange = createExchange({
      replication: engine.port,
      cursors,
      token: "tok",
      baseUrl: "https://mediador.local",
      seal,
      open: jsonOpen,
      fetch: withEmptyErasures(fetchMock),
    });

    await exchange.publish();

    // seal received the real operation, but the wire only ever carries what it returned.
    expect(seal).toHaveBeenCalledWith(op);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const sent = JSON.parse(init.body as string) as { opId: string; payload: string }[];
    expect(sent).toEqual([{ opId: "1", payload: "sealed:1" }]);
  });

  it("advances the published cursor only after a successful publish", async () => {
    const engine = fakeReplication([fakeOp("1", "a", 1), fakeOp("2", "a", 2)]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const fetchMock = vi.fn().mockRejectedValue(new Error("network down"));
    const exchange = createExchange({
      replication: engine.port,
      cursors,
      token: "tok",
      baseUrl: "https://mediador.local",
      seal: jsonSeal,
      open: jsonOpen,
      fetch: withEmptyErasures(fetchMock),
    });

    await expect(exchange.publish()).rejects.toThrow("network down");

    expect(await cursors.read()).toEqual({
      lastPublishedVV: {},
      lastMark: 0,
      lastTombstoneMark: 0,
    });
  });

  it("keeps an operation committed mid-publish exportable afterwards", async () => {
    const engine = fakeReplication([fakeOp("1", "a", 1)]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });

    // Gates the POST open so a commit can land while it's pending.
    let resolvePost: ((value: Response) => void) | undefined;
    const gatedPost = new Promise<Response>((resolve) => {
      resolvePost = resolve;
    });
    const fetchMock = vi.fn().mockReturnValue(gatedPost);
    const exchange = createExchange({
      replication: engine.port,
      cursors,
      token: "tok",
      baseUrl: "https://mediador.local",
      seal: jsonSeal,
      open: jsonOpen,
      fetch: withEmptyErasures(fetchMock),
    });

    const publishing = exchange.publish();
    // Ticks microtasks until the POST is issued, proving the commit below lands after `toPublish` is fixed.
    while (fetchMock.mock.calls.length === 0) {
      await Promise.resolve();
    }
    engine.commitLocally(fakeOp("2", "a", 2));
    resolvePost?.(okResponse());
    await publishing;

    const cursor = await cursors.read();
    const stillPending = engine.port.export(cursor.lastPublishedVV);
    expect(stillPending.map((o) => o.id)).toEqual(["2"]);
  });

  it("advances the mark cursor from what the server returned", async () => {
    const engine = fakeReplication([]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const rows = [
      { mark: 7, payload: JSON.stringify(fakeOp("x1", "b", 1)) },
      { mark: 8, payload: JSON.stringify(fakeOp("x2", "b", 2)) },
      { mark: 9, payload: JSON.stringify(fakeOp("x3", "b", 3)) },
    ];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okResponse(rows))
      .mockResolvedValueOnce(okResponse([]));
    const exchange = createExchange({
      replication: engine.port,
      cursors,
      token: "tok",
      baseUrl: "https://mediador.local",
      seal: jsonSeal,
      open: jsonOpen,
      fetch: withEmptyErasures(fetchMock),
    });

    const result = await exchange.requestSince();

    expect(result.applied).toBe(3);
    expect((await cursors.read()).lastMark).toBe(9);
    expect(
      engine
        .ops()
        .map((o) => o.id)
        .sort(),
    ).toEqual(["x1", "x2", "x3"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("drains multiple pages until the pull returns empty, aggregating results", async () => {
    const engine = fakeReplication([]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const page1 = [
      { mark: 1, payload: JSON.stringify(fakeOp("p1", "b", 1)) },
      { mark: 2, payload: JSON.stringify(fakeOp("p2", "b", 2)) },
      { mark: 3, payload: JSON.stringify(fakeOp("p3", "b", 3)) },
    ];
    const page2 = [
      { mark: 4, payload: JSON.stringify(fakeOp("p4", "b", 4)) },
      { mark: 5, payload: JSON.stringify(fakeOp("p5", "b", 5)) },
    ];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okResponse(page1))
      .mockResolvedValueOnce(okResponse(page2))
      .mockResolvedValueOnce(okResponse([]));
    const exchange = createExchange({
      replication: engine.port,
      cursors,
      token: "tok",
      baseUrl: "https://mediador.local",
      seal: jsonSeal,
      open: jsonOpen,
      fetch: withEmptyErasures(fetchMock),
    });

    const result = await exchange.requestSince();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.applied).toBe(5);
    expect(result.duplicates).toBe(0);
    // The last page's snapshot wins, not a sum or union across pages.
    expect(result.gaps).toEqual({ totalOps: 5 });
    expect(
      engine
        .ops()
        .map((o) => o.id)
        .sort(),
    ).toEqual(["p1", "p2", "p3", "p4", "p5"]);
    expect((await cursors.read()).lastMark).toBe(5);
    const [secondUrl] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(secondUrl).toBe("https://mediador.local/log?since=3");
  });

  it("stops draining after an empty first page, without spinning", async () => {
    const engine = fakeReplication([]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    // No fallback response: a spinning loop fails loudly here instead of hanging.
    const fetchMock = vi.fn().mockResolvedValueOnce(okResponse([]));
    const exchange = createExchange({
      replication: engine.port,
      cursors,
      token: "tok",
      baseUrl: "https://mediador.local",
      seal: jsonSeal,
      open: jsonOpen,
      fetch: withEmptyErasures(fetchMock),
    });

    const result = await exchange.requestSince();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      applied: 0,
      duplicates: 0,
      gaps: { totalOps: 0 },
      divergences: [],
      unreadable: 0,
      erased: 0,
    });
    expect((await cursors.read()).lastMark).toBe(0);
  });

  it("does not advance the mark cursor when the pull fails", async () => {
    const engine = fakeReplication([]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 5 });
    const fetchMock = vi.fn().mockRejectedValue(new Error("network down"));
    const exchange = createExchange({
      replication: engine.port,
      cursors,
      token: "tok",
      baseUrl: "https://mediador.local",
      seal: jsonSeal,
      open: jsonOpen,
      fetch: withEmptyErasures(fetchMock),
    });

    await expect(exchange.requestSince()).rejects.toThrow("network down");

    expect((await cursors.read()).lastMark).toBe(5);
  });

  it("publishing twice does not republish", async () => {
    const engine = fakeReplication([fakeOp("1", "a", 1), fakeOp("2", "a", 2)]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    const exchange = createExchange({
      replication: engine.port,
      cursors,
      token: "tok",
      baseUrl: "https://mediador.local",
      seal: jsonSeal,
      open: jsonOpen,
      fetch: withEmptyErasures(fetchMock),
    });

    const first = await exchange.publish();
    const second = await exchange.publish();

    expect(first).toEqual({ published: 2 });
    expect(second).toEqual({ published: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends the bearer token on both calls", async () => {
    const engine = fakeReplication([fakeOp("1", "a", 1)]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const fetchMock = vi.fn().mockResolvedValue(okResponse([]));
    const exchange = createExchange({
      replication: engine.port,
      cursors,
      token: "secret-token-123",
      baseUrl: "https://mediador.local",
      seal: jsonSeal,
      open: jsonOpen,
      fetch: withEmptyErasures(fetchMock),
    });

    await exchange.publish();
    await exchange.requestSince();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const call of fetchMock.mock.calls) {
      const init = call[1] as RequestInit;
      const headers = init.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer secret-token-123");
    }
  });

  it("does not re-offer operations pulled from another replica on the next publish", async () => {
    const engine = fakeReplication([fakeOp("a1", "a", 1)]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const pulledRows = [
      { mark: 1, payload: JSON.stringify(fakeOp("b1", "b", 1)) },
      { mark: 2, payload: JSON.stringify(fakeOp("b2", "b", 2)) },
    ];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okResponse(pulledRows))
      .mockResolvedValueOnce(okResponse([]))
      .mockResolvedValueOnce(okResponse());
    const exchange = createExchange({
      replication: engine.port,
      cursors,
      token: "tok",
      baseUrl: "https://mediador.local",
      seal: jsonSeal,
      open: jsonOpen,
      fetch: withEmptyErasures(fetchMock),
    });

    await exchange.requestSince();
    await exchange.publish();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [, publishInit] = fetchMock.mock.calls[2] as [string, RequestInit];
    const sent = JSON.parse(publishInit.body as string) as { opId: string }[];
    expect(sent.map((item) => item.opId)).toEqual(["a1"]);
  });

  /** Drives chunking with a small injected `publishBatchSize` rather than a real large backlog. */
  describe("publish() batches a backlog larger than publishBatchSize", () => {
    it("splits it into more than one POST, advancing the cursor after each confirmed batch", async () => {
      // Shuffled, not ascending — real backlogs arrive in no guaranteed order.
      const ops = [3, 5, 1, 4, 2].map((n) => fakeOp(String(n), "a", n));
      const engine = fakeReplication(ops);
      const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
      const fetchMock = vi.fn().mockResolvedValue(okResponse());
      const exchange = createExchange({
        replication: engine.port,
        cursors,
        token: "tok",
        baseUrl: "https://mediador.local",
        seal: jsonSeal,
        open: jsonOpen,
        fetch: withEmptyErasures(fetchMock),
        publishBatchSize: 2,
      });

      const result = await exchange.publish();

      expect(result).toEqual({ published: 5 });
      // 2 + 2 + 1: ceil(5 / 2) POSTs, not one.
      expect(fetchMock).toHaveBeenCalledTimes(3);
      const sentIds = fetchMock.mock.calls.map(([, init]) =>
        (JSON.parse((init as RequestInit).body as string) as { opId: string }[]).map(
          (item) => item.opId,
        ),
      );
      expect(sentIds).toEqual([["1", "2"], ["3", "4"], ["5"]]);
      expect(engine.port.export((await cursors.read()).lastPublishedVV)).toEqual([]);
    });

    it("keeps an earlier batch's progress when a later batch in the same call fails", async () => {
      const ops = [4, 2, 3, 1].map((n) => fakeOp(String(n), "a", n));
      const engine = fakeReplication(ops);
      const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(okResponse())
        .mockResolvedValueOnce(new Response(null, { status: 413 }));
      const exchange = createExchange({
        replication: engine.port,
        cursors,
        token: "tok",
        baseUrl: "https://mediador.local",
        seal: jsonSeal,
        open: jsonOpen,
        fetch: withEmptyErasures(fetchMock),
        publishBatchSize: 2,
      });

      await expect(exchange.publish()).rejects.toThrow("status 413");

      expect(fetchMock).toHaveBeenCalledTimes(2);
      // Sorted before comparing: the claim is about which ops are pending, not listing order.
      const stillPending = engine.port.export((await cursors.read()).lastPublishedVV);
      expect(stillPending.map((o) => o.id).sort()).toEqual(["3", "4"]);
    });

    it("does not split a backlog that already fits in one batch", async () => {
      const engine = fakeReplication([fakeOp("1", "a", 1), fakeOp("2", "a", 2)]);
      const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
      const fetchMock = vi.fn().mockResolvedValue(okResponse());
      const exchange = createExchange({
        replication: engine.port,
        cursors,
        token: "tok",
        baseUrl: "https://mediador.local",
        seal: jsonSeal,
        open: jsonOpen,
        fetch: withEmptyErasures(fetchMock),
        publishBatchSize: 500,
      });

      await exchange.publish();

      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("publish() with a backlog the store handed back out of order", () => {
    /** A fixed permutation, not a fresh shuffle per run, so assertions are reproducible. */
    const RESTART_ORDER = [10, 1, 7, 17, 18, 8, 3, 15, 6, 13, 4, 14, 19, 20, 9, 5, 12, 11, 16, 2];
    const ALL_SEQS = [...RESTART_ORDER].sort((a, b) => a - b);

    function restartedBacklog(): Op[] {
      // The fixture must actually be out of order, or this proves nothing.
      expect(RESTART_ORDER).not.toEqual(ALL_SEQS);
      return RESTART_ORDER.map((seq) => fakeOp(String(seq), "a", seq));
    }

    /** The operations the mediador actually received: only confirmed POSTs. */
    function deliveredSeqs(calls: readonly unknown[][], confirmed: number): number[] {
      return calls
        .slice(0, confirmed)
        .flatMap(([, init]) =>
          (JSON.parse((init as RequestInit).body as string) as { opId: string }[]).map((item) =>
            Number(item.opId),
          ),
        );
    }

    function sortedSeqs(seqs: readonly number[]): number[] {
      return [...seqs].sort((a, b) => a - b);
    }

    it("leaves every operation delivered or still exportable when a later batch is refused", async () => {
      const engine = fakeReplication(restartedBacklog());
      const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(okResponse())
        .mockResolvedValueOnce(new Response(null, { status: 413 }));
      const exchange = createExchange({
        replication: engine.port,
        cursors,
        token: "tok",
        baseUrl: "https://mediador.local",
        seal: jsonSeal,
        open: jsonOpen,
        fetch: withEmptyErasures(fetchMock),
        publishBatchSize: 5,
      });

      await expect(exchange.publish()).rejects.toThrow("status 413");

      const delivered = deliveredSeqs(fetchMock.mock.calls, 1);
      const stillExportable = engine.port
        .export((await cursors.read()).lastPublishedVV)
        .map((o) => Number(o.id));

      expect(delivered).toHaveLength(5);
      // No op is ever silently discarded: on the mediador or still offered by export(), never neither.
      expect(sortedSeqs([...delivered, ...stillExportable])).toEqual(ALL_SEQS);
    });

    it("keeps the pending count honest when the publish is interrupted between batches, with no error at all", async () => {
      const engine = fakeReplication(restartedBacklog());
      const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
      // Batch 2's POST never settles, and never rejects either.
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(okResponse())
        .mockReturnValue(new Promise<Response>(() => {}));
      const exchange = createExchange({
        replication: engine.port,
        cursors,
        token: "tok",
        baseUrl: "https://mediador.local",
        seal: jsonSeal,
        open: jsonOpen,
        fetch: withEmptyErasures(fetchMock),
        publishBatchSize: 5,
      });

      // Deliberately never awaited: this publish call does not finish.
      void exchange.publish();
      while (fetchMock.mock.calls.length < 2) await Promise.resolve();

      const delivered = deliveredSeqs(fetchMock.mock.calls, 1);
      const pending = engine.port
        .export((await cursors.read()).lastPublishedVV)
        .map((o) => Number(o.id));

      expect(delivered).toHaveLength(5);
      expect(pending).toHaveLength(15);
      expect(sortedSeqs([...delivered, ...pending])).toEqual(ALL_SEQS);
    });
  });

  it("skips a row that cannot be parsed, counts it, and still applies the rest of the page", async () => {
    const engine = fakeReplication([]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const rows = [
      { mark: 1, payload: JSON.stringify(fakeOp("x1", "b", 1)) },
      { mark: 2, payload: "this is not { valid json at all, and never will be" },
      { mark: 3, payload: JSON.stringify(fakeOp("x3", "b", 3)) },
    ];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okResponse(rows))
      .mockResolvedValueOnce(okResponse([]));
    const exchange = createExchange({
      replication: engine.port,
      cursors,
      token: "tok",
      baseUrl: "https://mediador.local",
      seal: jsonSeal,
      open: jsonOpen,
      fetch: withEmptyErasures(fetchMock),
    });

    const result = await exchange.requestSince();

    expect(result.applied).toBe(2);
    expect(result.unreadable).toBe(1);
    expect((await cursors.read()).lastMark).toBe(3);
    expect(
      engine
        .ops()
        .map((o) => o.id)
        .sort(),
    ).toEqual(["x1", "x3"]);
  });

  it("counts a row open refuses, without ever importing it", async () => {
    const engine = fakeReplication([]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    // Valid JSON on its own terms: only `open` saying no can make this row unreadable.
    const rows = [{ mark: 1, payload: JSON.stringify(fakeOp("x1", "b", 1)) }];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okResponse(rows))
      .mockResolvedValueOnce(okResponse([]));
    const exchange = createExchange({
      replication: engine.port,
      cursors,
      token: "tok",
      baseUrl: "https://mediador.local",
      seal: jsonSeal,
      open: async () => ({ unreadable: true }),
      fetch: withEmptyErasures(fetchMock),
    });

    const result = await exchange.requestSince();

    expect(result.unreadable).toBe(1);
    expect(result.applied).toBe(0);
    // import() runs on both the row's page and the trailing empty one, always with an empty list: the row never entered it.
    expect(engine.importCalls).toEqual([[], []]);
  });

  it("keeps the unreadable count from pages that already drained when a later page fails", async () => {
    const engine = fakeReplication([]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const firstPage = [
      { mark: 1, payload: "not json" },
      { mark: 2, payload: "still not json" },
    ];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okResponse(firstPage))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const exchange = createExchange({
      replication: engine.port,
      cursors,
      token: "tok",
      baseUrl: "https://mediador.local",
      seal: jsonSeal,
      open: jsonOpen,
      fetch: withEmptyErasures(fetchMock),
    });

    const failure = await exchange.requestSince().then(
      () => undefined,
      (err: unknown) => err,
    );

    expect(failure).toBeInstanceOf(PullInterruptedError);
    expect((failure as PullInterruptedError).partial.unreadable).toBe(2);
    // These rows are unreachable now; the count must survive the failure.
    expect((await cursors.read()).lastMark).toBe(2);
    expect((failure as PullInterruptedError).cause).toBeInstanceOf(TypeError);
    expect((failure as PullInterruptedError).message).toBe("Failed to fetch");
  });

  it("fails loudly instead of spinning when a non-empty page makes no progress", async () => {
    const engine = fakeReplication([]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 5 });
    const stuckRows = [{ mark: 3, payload: JSON.stringify(fakeOp("x1", "b", 1)) }];
    // No fallback response: a spinning loop fails loudly here instead of hanging.
    const fetchMock = vi.fn().mockResolvedValueOnce(okResponse(stuckRows));
    const exchange = createExchange({
      replication: engine.port,
      cursors,
      token: "tok",
      baseUrl: "https://mediador.local",
      seal: jsonSeal,
      open: jsonOpen,
      fetch: withEmptyErasures(fetchMock),
    });

    await expect(exchange.requestSince()).rejects.toThrow(/no progress/);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fails loudly instead of spinning when a page's mark is not a number", async () => {
    const engine = fakeReplication([]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const rows = [{ mark: "oops" as unknown as number, payload: "not json either" }];
    const fetchMock = vi.fn().mockResolvedValueOnce(okResponse(rows));
    const exchange = createExchange({
      replication: engine.port,
      cursors,
      token: "tok",
      baseUrl: "https://mediador.local",
      seal: jsonSeal,
      open: jsonOpen,
      fetch: withEmptyErasures(fetchMock),
    });

    await expect(exchange.requestSince()).rejects.toThrow(/no progress/);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Never written as NaN.
    expect((await cursors.read()).lastMark).toBe(0);
  });

  it("deduplicates a divergence reported by more than one page of the same drain", async () => {
    const divergence: Divergence = {
      kind: "value",
      entity: { kind: "patient", id: "p1" },
      field: "notes",
      ops: ["op-a" as never, "op-b" as never],
    };
    const engine = fakeReplication([], [divergence]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const page1 = [{ mark: 1, payload: JSON.stringify(fakeOp("p1", "b", 1)) }];
    const page2 = [{ mark: 2, payload: JSON.stringify(fakeOp("p2", "b", 2)) }];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okResponse(page1))
      .mockResolvedValueOnce(okResponse(page2))
      .mockResolvedValueOnce(okResponse([]));
    const exchange = createExchange({
      replication: engine.port,
      cursors,
      token: "tok",
      baseUrl: "https://mediador.local",
      seal: jsonSeal,
      open: jsonOpen,
      fetch: withEmptyErasures(fetchMock),
    });

    const result = await exchange.requestSince();

    expect(result.divergences).toEqual([divergence]);
  });

  // Both pairs name the same first entity, so a dedup key reading only that entity
  // would report one of the two disputes and silently drop the other.
  it("keeps two identity divergences apart when they share an entity", async () => {
    const pair = (other: string): Divergence => ({
      kind: "identity",
      entity: { kind: "patient", id: "p1" },
      other: { kind: "patient", id: other },
      ops: [`op-${other}-a` as never, `op-${other}-b` as never],
    });
    const divergences = [pair("p2"), pair("p3")];
    const engine = fakeReplication([], divergences);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        okResponse([{ mark: 1, payload: JSON.stringify(fakeOp("p1", "b", 1)) }]),
      )
      .mockResolvedValueOnce(
        okResponse([{ mark: 2, payload: JSON.stringify(fakeOp("p2", "b", 2)) }]),
      )
      .mockResolvedValueOnce(okResponse([]));
    const exchange = createExchange({
      replication: engine.port,
      cursors,
      token: "tok",
      baseUrl: "https://mediador.local",
      seal: jsonSeal,
      open: jsonOpen,
      fetch: withEmptyErasures(fetchMock),
    });

    const result = await exchange.requestSince();

    expect(result.divergences).toEqual(divergences);
  });
});

describe("createExchange erasures", () => {
  /** Routes the log drain to one empty page and the erasure drain to `pages`. */
  function erasureFetch(pages: readonly (readonly { mark: number; opId: string }[])[]) {
    let next = 0;
    return vi.fn((url: string) => {
      if (!String(url).includes("/erasures")) return Promise.resolve(okResponse([]));
      const page = pages[next++] ?? [];
      return Promise.resolve(okResponse(page));
    });
  }

  function exchangeWith(
    engine: ReturnType<typeof fakeReplication>,
    cursors: CursorStore,
    fetchMock: ReturnType<typeof vi.fn>,
  ) {
    return createExchange({
      replication: engine.port,
      cursors,
      token: "tok",
      baseUrl: "https://mediador.local",
      seal: jsonSeal,
      open: jsonOpen,
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });
  }

  it("deletes the operations the mediador has tombstoned", async () => {
    const engine = fakeReplication([fakeOp("1", "a", 1), fakeOp("2", "a", 2)]);
    const cursors = memoryCursors({ lastPublishedVV: { a: 2 }, lastMark: 9 });
    const exchange = exchangeWith(engine, cursors, erasureFetch([[{ mark: 1, opId: "1" }]]));

    const result = await exchange.requestSince();

    expect(result.erased).toBe(1);
    expect(engine.ops().map((o) => o.id)).toEqual(["2"]);
    expect((await cursors.read()).lastTombstoneMark).toBe(1);
  });

  it("keeps the published cursor, so an erased operation is never re-offered", async () => {
    const engine = fakeReplication([fakeOp("1", "a", 1), fakeOp("2", "a", 2)]);
    const cursors = memoryCursors({ lastPublishedVV: { a: 2 }, lastMark: 4 });
    const exchange = exchangeWith(engine, cursors, erasureFetch([[{ mark: 1, opId: "1" }]]));

    await exchange.requestSince();

    // Erasing is not un-seeing: retracting this would make the replica ask for
    // the operation again, and publish() re-offer what it still holds.
    const cursor = await cursors.read();
    expect(cursor.lastPublishedVV).toEqual({ a: 2 });
    expect(cursor.lastMark).toBe(4);
  });

  it("drains the erasure pages until one comes back empty", async () => {
    const engine = fakeReplication([fakeOp("1", "a", 1), fakeOp("2", "a", 2), fakeOp("3", "a", 3)]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    // A short page is not the end: only the empty one ends the drain.
    const exchange = exchangeWith(
      engine,
      cursors,
      erasureFetch([
        [
          { mark: 1, opId: "1" },
          { mark: 2, opId: "2" },
        ],
        [{ mark: 3, opId: "3" }],
      ]),
    );

    const result = await exchange.requestSince();

    expect(result.erased).toBe(3);
    expect(engine.ops()).toEqual([]);
    expect((await cursors.read()).lastTombstoneMark).toBe(3);
  });

  it("leaves the tombstone cursor where it was when a page fails", async () => {
    const engine = fakeReplication([fakeOp("1", "a", 1)]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const fetchMock = vi.fn((url: string) =>
      String(url).includes("/erasures")
        ? Promise.resolve({ ok: false, status: 503 } as Response)
        : Promise.resolve(okResponse([])),
    );
    const exchange = exchangeWith(engine, cursors, fetchMock);

    await expect(exchange.requestSince()).rejects.toThrow(PullInterruptedError);

    expect((await cursors.read()).lastTombstoneMark).toBe(0);
    expect(engine.ops().map((o) => o.id)).toEqual(["1"]);
  });

  it("keeps the progress of erasure pages that succeeded before one failed", async () => {
    const engine = fakeReplication([fakeOp("1", "a", 1), fakeOp("2", "a", 2)]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    let erasureCalls = 0;
    const fetchMock = vi.fn((url: string) => {
      if (!String(url).includes("/erasures")) return Promise.resolve(okResponse([]));
      erasureCalls++;
      return erasureCalls === 1
        ? Promise.resolve(okResponse([{ mark: 1, opId: "1" }]))
        : Promise.resolve({ ok: false, status: 500 } as Response);
    });
    const exchange = exchangeWith(engine, cursors, fetchMock);

    await expect(exchange.requestSince()).rejects.toThrow(PullInterruptedError);

    // The first page is not re-drained on the next attempt.
    expect((await cursors.read()).lastTombstoneMark).toBe(1);
    expect(engine.ops().map((o) => o.id)).toEqual(["2"]);
  });

  it("counts only the tombstones naming an operation this replica still held", async () => {
    const engine = fakeReplication([fakeOp("1", "a", 1)]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const exchange = exchangeWith(
      engine,
      cursors,
      erasureFetch([
        [
          { mark: 1, opId: "1" },
          { mark: 2, opId: "never-arrived-here" },
        ],
      ]),
    );

    const result = await exchange.requestSince();

    expect(result.erased).toBe(1);
    expect((await cursors.read()).lastTombstoneMark).toBe(2);
  });

  it("asks the mediador to erase, with the bearer token", async () => {
    const engine = fakeReplication([]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const fetchMock = vi.fn().mockResolvedValue(okResponse({ erased: 2 }));
    const exchange = exchangeWith(engine, cursors, fetchMock);

    const result = await exchange.erase(["1", "2"]);

    expect(result).toEqual({ erased: 2 });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://mediador.local/erasures");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    expect(JSON.parse(init.body as string)).toEqual({ opIds: ["1", "2"], blobNames: [] });
  });

  it("names the photographs an erasure takes with it", async () => {
    const engine = fakeReplication([]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const fetchMock = vi.fn().mockResolvedValue(okResponse({ erased: 1 }));
    const exchange = exchangeWith(engine, cursors, fetchMock);

    await exchange.erase(["1"], ["a".repeat(64)]);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      opIds: ["1"],
      blobNames: ["a".repeat(64)],
    });
  });

  it("names no photograph when an erasure took none", async () => {
    const engine = fakeReplication([]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const fetchMock = vi.fn().mockResolvedValue(okResponse({ erased: 1 }));
    const exchange = exchangeWith(engine, cursors, fetchMock);

    await exchange.erase(["1"]);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ opIds: ["1"], blobNames: [] });
  });

  it("reports a refused erasure rather than claiming it happened", async () => {
    const engine = fakeReplication([]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 401 } as Response);
    const exchange = exchangeWith(engine, cursors, fetchMock);

    await expect(exchange.erase(["1"])).rejects.toThrow("status 401");
  });

  it("tells a withdrawn replica apart from a publish worth retrying", async () => {
    const engine = fakeReplication([fakeOp("1", "a", 1)]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const exchange = exchangeWith(
      engine,
      cursors,
      vi.fn().mockResolvedValue({ ok: false, status: 403 } as Response),
    );

    await expect(exchange.publish()).rejects.toThrow(RevokedError);
  });

  it("carries the withdrawal out of a pull, under the interruption that wraps it", async () => {
    const engine = fakeReplication([]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const exchange = exchangeWith(
      engine,
      cursors,
      vi.fn().mockResolvedValue({ ok: false, status: 403 } as Response),
    );

    const failure = await exchange.requestSince().catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(PullInterruptedError);
    expect((failure as PullInterruptedError).cause).toBeInstanceOf(RevokedError);
  });

  it("leaves an unknown token a plain failure, since it is not a withdrawal", async () => {
    const engine = fakeReplication([fakeOp("1", "a", 1)]);
    const cursors = memoryCursors({ lastPublishedVV: {}, lastMark: 0 });
    const exchange = exchangeWith(
      engine,
      cursors,
      vi.fn().mockResolvedValue({ ok: false, status: 401 } as Response),
    );

    // A device cleared on a 401 would lose everything it had not sent the day
    // the mediador's own database was replaced.
    const failure = await exchange.publish().catch((e: unknown) => e);

    expect(failure).not.toBeInstanceOf(RevokedError);
    expect((failure as Error).message).toContain("status 401");
  });
});
