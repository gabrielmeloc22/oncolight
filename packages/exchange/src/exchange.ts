import type { Divergence, Engine, ImportResult, Op, VersionVector } from "@multi-class-crdt/engine";

/**
 * The first layer aware a server exists and that reaching it can fail
 * mid-operation. Payloads are opaque here: only `.id` is read off an
 * operation, for the wire format's `opId`.
 */

export type { Divergence, ImportResult, VersionVector };

export type PullResult = ImportResult & {
  /** Rows skipped because they couldn't be opened. Counted, never silently dropped. */
  readonly unreadable: number;
  /** Operations this replica held and deleted because the mediador had tombstoned them. */
  readonly erased: number;
};

/** Thrown when a drain fails partway through, carrying counts from the pages that already succeeded. */
export class PullInterruptedError extends Error {
  readonly partial: PullResult;

  constructor(cause: unknown, partial: PullResult) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "PullInterruptedError";
    this.partial = partial;
  }
}

/**
 * The mediador has withdrawn this replica's access. Every other failure here is
 * worth retrying; this one never is, and the caller is expected to act on it.
 */
export class RevokedError extends Error {
  constructor(what: string) {
    super(`exchange: ${what} refused, this replica's access was withdrawn`);
    this.name = "RevokedError";
  }
}

/**
 * `lastPublishedVV` is the caller's causal position, fed back into
 * `export()`. `lastMark` is the server's arrival order, fed into
 * `GET /log?since=`, so the server only ever counts rows.
 * `lastTombstoneMark` is the same idea over the erasure list, which has its own
 * order: a tombstone is recorded long after the operation it names arrived.
 */
export type Cursor = {
  readonly lastPublishedVV: VersionVector;
  readonly lastMark: number;
  readonly lastTombstoneMark: number;
};

export type CursorStore = {
  read(): Promise<Cursor>;
  write(next: Cursor): Promise<void>;
};

/** Max operations per `publish()` POST. */
export const DEFAULT_PUBLISH_BATCH_SIZE = 500;

export type ExchangeDeps = {
  readonly replication: Engine["replication"];
  readonly cursors: CursorStore;
  readonly token: string;
  readonly baseUrl: string;
  /** Defaults to `globalThis.fetch`. */
  readonly fetch?: typeof globalThis.fetch;
  /** Caps operations per `publish()` POST; above this the backlog is sent as multiple requests instead of one that could 413 forever. Defaults to `DEFAULT_PUBLISH_BATCH_SIZE`. */
  readonly publishBatchSize?: number;
  /** Functions, not a key: this package never learns what protects a payload, only that one goes out. */
  readonly seal: (op: Op) => Promise<string>;
  /** Mirrors `seal`: a row that won't open is reported, never thrown or guessed at. */
  readonly open: (payload: string) => Promise<Op | { readonly unreadable: true }>;
};

/** Row shape returned by `GET /log?since=`: a mark and an opaque payload. */
type LogRow = { readonly mark: number; readonly payload: string };

/** Row shape returned by `GET /erasures?since=`. An op id is all an erasure needs. */
type TombstoneRow = { readonly mark: number; readonly opId: string };

/** Dedup key for a `Divergence`: excludes `ops` since it names the same competing operations either time. */
function divergenceKey(d: Divergence): string {
  const entity = `${d.entity.kind}/${d.entity.id}`;
  switch (d.kind) {
    case "value":
      return `value/${entity}/${d.field}`;
    case "correction":
      return `correction/${entity}/${d.target}`;
    // Both entities, in the canonical order the engine reports them.
    case "identity":
      return `identity/${entity}/${d.other.kind}/${d.other.id}`;
  }
}

/**
 * Of the endpoints this client calls, the mediador answers 403 for one reason
 * only, which is a replica it no longer carries operations for.
 */
function failed(what: string, res: { readonly status: number }): Error {
  return res.status === 403
    ? new RevokedError(what)
    : new Error(`exchange: ${what} failed with status ${res.status}`);
}

/** Duplicated rather than imported, to keep this module free of runtime deps. */
function joinVV(a: VersionVector, b: VersionVector): VersionVector {
  const out: Record<string, number> = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = Math.max(out[k] ?? 0, v);
  return out;
}

/** Sorts a backlog by replica, then ascending by that replica's own sequence — the order `advancePublished` requires. */
function sortForPublish(ops: readonly Op[]): readonly Op[] {
  return [...ops].sort((a, b) => {
    if (a.replica !== b.replica) return a.replica < b.replica ? -1 : 1;
    return (a.vv[a.replica] ?? 0) - (b.vv[b.replica] ?? 0);
  });
}

/**
 * Requires `sent` sorted ascending by each replica's own sequence; otherwise
 * the cursor advances past unsent operations and they are never exported
 * again. Raises only each op's own `replica` entry, not its whole `vv`.
 */
function advancePublished(vv: VersionVector, sent: readonly Op[]): VersionVector {
  const out: Record<string, number> = { ...vv };
  for (const op of sent) {
    out[op.replica] = Math.max(out[op.replica] ?? 0, op.vv[op.replica] ?? 0);
  }
  return out;
}

export function createExchange(deps: ExchangeDeps): {
  publish(): Promise<{ published: number }>;
  requestSince(): Promise<PullResult>;
  erase(opIds: readonly string[], blobNames?: readonly string[]): Promise<{ erased: number }>;
} {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const authHeader = { Authorization: `Bearer ${deps.token}` };
  const publishBatchSize = deps.publishBatchSize ?? DEFAULT_PUBLISH_BATCH_SIZE;

  return {
    async publish() {
      const cursor = await deps.cursors.read();
      // Snapshotted once: an op committed after this point stays exportable next call.
      const toPublish = sortForPublish(deps.replication.export(cursor.lastPublishedVV));
      if (toPublish.length === 0) return { published: 0 };

      // Each chunk's cursor is written before the next chunk is built, so a
      // failure partway through keeps every earlier chunk's progress.
      let lastPublishedVV = cursor.lastPublishedVV;
      let published = 0;
      for (let start = 0; start < toPublish.length; start += publishBatchSize) {
        const batch = toPublish.slice(start, start + publishBatchSize);
        const body = await Promise.all(
          batch.map(async (op) => ({ opId: op.id, payload: await deps.seal(op) })),
        );
        const res = await fetchFn(`${deps.baseUrl}/log`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...authHeader },
          body: JSON.stringify(body),
        });
        if (!res.ok) throw failed("publish", res);

        lastPublishedVV = advancePublished(lastPublishedVV, batch);
        await deps.cursors.write({ ...cursor, lastPublishedVV });
        published += batch.length;
      }
      return { published };
    },

    /**
     * Asks the mediador to stop carrying these operations and to refuse them if
     * they are ever pushed again, and to delete the photographs they named. The
     * caller drops its own copies; every other device drops theirs on its next
     * `requestSince()`.
     */
    async erase(opIds, blobNames = []) {
      const res = await fetchFn(`${deps.baseUrl}/erasures`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeader },
        // The names travel with the ids: a sealed blob tells the mediador
        // nothing about which operation named it, so the caller must.
        body: JSON.stringify({ opIds, blobNames }),
      });
      if (!res.ok) throw failed("erasure", res);
      return (await res.json()) as { erased: number };
    },

    async requestSince() {
      let cursor = await deps.cursors.read();
      let applied = 0;
      let duplicates = 0;
      let unreadable = 0;
      let erased = 0;
      let gaps: ImportResult["gaps"] = {};
      const divergences: Divergence[] = [];
      const seenDivergences = new Set<string>();

      try {
        // Drains until a page comes back empty — the server gives no other "more remains" signal.
        for (;;) {
          const res = await fetchFn(`${deps.baseUrl}/log?since=${cursor.lastMark}`, {
            headers: { ...authHeader },
          });
          if (!res.ok) throw failed("pull", res);

          const rows = (await res.json()) as readonly LogRow[];
          // A row that won't open is skipped and counted, not imported, or the
          // cursor would stick, re-fetching the same page forever.
          const incoming: Op[] = [];
          for (const row of rows) {
            const opened = await deps.open(row.payload);
            if ("unreadable" in opened) {
              unreadable++;
            } else {
              incoming.push(opened);
            }
          }

          const page = await deps.replication.import(incoming);
          applied += page.applied;
          duplicates += page.duplicates;
          // Recomputed over the whole log on every import: the latest page's
          // value already is the final state, never summed or unioned.
          gaps = page.gaps;
          // Deduped across pages: a page touching the same entity again can report the same divergence twice.
          for (const d of page.divergences) {
            const key = divergenceKey(d);
            if (seenDivergences.has(key)) continue;
            seenDivergences.add(key);
            divergences.push(d);
          }

          if (rows.length === 0) break;

          const highestMark = rows.reduce((max, row) => Math.max(max, row.mark), cursor.lastMark);
          // `Number.isFinite` guards a non-numeric `mark`: `Math.max` over one
          // yields NaN, and `NaN <= anything` is false, so the bound check
          // alone would never fire and the cursor would go to NaN.
          if (!Number.isFinite(highestMark) || highestMark <= cursor.lastMark) {
            throw new Error("exchange: pull made no progress on a non-empty page");
          }
          // Folds pulled ops' vv into `lastPublishedVV`, or a later publish()
          // re-offers every op another replica ever wrote.
          const advanced = incoming.reduce((acc, op) => joinVV(acc, op.vv), cursor.lastPublishedVV);
          cursor = { ...cursor, lastPublishedVV: advanced, lastMark: highestMark };
          // Written per page: a failure on the next page leaves the cursor at the last page that succeeded.
          await deps.cursors.write(cursor);
        }

        // Drained after the log, so an operation pulled in this same cycle and
        // already tombstoned is dropped now rather than surviving until the next.
        // Same convention as above: only an empty page ends the drain.
        for (;;) {
          const res = await fetchFn(`${deps.baseUrl}/erasures?since=${cursor.lastTombstoneMark}`, {
            headers: { ...authHeader },
          });
          if (!res.ok) throw failed("erasure pull", res);

          const rows = (await res.json()) as readonly TombstoneRow[];
          if (rows.length === 0) break;

          // The version vector keeps these positions: deleting an operation is
          // not the same as never having seen it, or this would re-fetch them.
          erased += await deps.replication.remove(rows.map((row) => row.opId as Op["id"]));

          const highestMark = rows.reduce(
            (max, row) => Math.max(max, row.mark),
            cursor.lastTombstoneMark,
          );
          if (!Number.isFinite(highestMark) || highestMark <= cursor.lastTombstoneMark) {
            throw new Error("exchange: erasure pull made no progress on a non-empty page");
          }
          cursor = { ...cursor, lastTombstoneMark: highestMark };
          await deps.cursors.write(cursor);
        }
      } catch (cause) {
        throw new PullInterruptedError(cause, {
          applied,
          duplicates,
          gaps,
          divergences,
          unreadable,
          erased,
        });
      }
      return { applied, duplicates, gaps, divergences, unreadable, erased };
    },
  };
}
