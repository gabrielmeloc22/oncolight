import { type Engine, type Op, type OpDraft, WORKSPACE } from "@multi-class-crdt/engine";
import {
  open as envelopeOpen,
  seal as envelopeSeal,
  generateKey,
  type Keys,
  openBlob,
  type Sealed,
  sealBlob,
  unwrapKey,
  wrapKey,
} from "@multi-class-crdt/envelope";
import { distributeKey } from "@multi-class-crdt/schema-oncolight";

/** Raw AES-GCM key material, base64 — the same encoding Login.tsx mints and stores. */
export async function importWorkspaceKey(base64: string): Promise<CryptoKey> {
  const raw = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", true, ["encrypt", "decrypt"]);
}

/** Reverse of importWorkspaceKey — a joining device unwraps a key from the admission code and needs it back in vault storage format. */
export async function exportWorkspaceKey(key: CryptoKey): Promise<string> {
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  return btoa(String.fromCharCode(...raw));
}

/** Scope-to-key map, built from the log in one pass. Memory only. */
export async function keyMapFrom(ops: readonly Op[], workspace: CryptoKey): Promise<Keys> {
  const content = new Map<string, CryptoKey>();
  for (const op of ops) {
    if (op.type !== "event" || op.entity.kind !== "patientKey") continue;
    const { wrapped } = op.payload as { readonly wrapped: string };
    content.set(op.scope, await unwrapKey(wrapped, workspace));
  }
  return { workspace, content: (scope) => content.get(scope) };
}

/** Patient scopes `drafts` touch that `existing` carries no key for yet; the workspace scope never needs one. */
function scopesNeedingKeys(existing: readonly Op[], drafts: readonly OpDraft[]): string[] {
  const known = new Set(existing.filter((o) => o.entity.kind === "patientKey").map((o) => o.scope));
  return [
    ...new Set(
      drafts.map((d) => d.scope).filter((scope) => scope !== WORKSPACE && !known.has(scope)),
    ),
  ];
}

/**
 * Mints a content key for any new patient scope in `drafts` and prefixes its
 * distribution draft, so the key always lands at a lower sequence than the
 * clinical writes it unlocks — minting at publish time would reverse that.
 */
export async function commitWithKeys(
  engine: Engine,
  workspaceKeyBase64: string,
  drafts: readonly OpDraft[],
): Promise<void> {
  const missing = scopesNeedingKeys(engine.replication.export({}), drafts);
  if (missing.length === 0) {
    await engine.record.commit(drafts);
    return;
  }
  const workspace = await importWorkspaceKey(workspaceKeyBase64);
  const keyDrafts: OpDraft[] = [];
  for (const scope of missing) {
    const contentKey = await generateKey();
    keyDrafts.push(...distributeKey(scope, await wrapKey(contentKey, workspace)));
  }
  await engine.record.commit([...keyDrafts, ...drafts]);
}

/** The key-distribution op carries the content key, so it must open with one everybody already has. */
function sealedWithFor(op: Op): "workspace" | "content" {
  return op.entity.kind === "patientKey" || op.scope === WORKSPACE ? "workspace" : "content";
}

/**
 * `seal`/`open` for `ExchangeDeps`, closed over one content-key cache per sync
 * session. The log is the source of truth and always wins when it has an
 * answer for a scope — `harvested` only fills the gap for a key-distribution
 * row that opened before its own import, the one case the log can't yet
 * answer: the only way a patient and the first clinical write about them can
 * share a pull page.
 */
export function cryptoDeps(
  replication: Engine["replication"],
  workspaceKeyBase64: string,
  epoch: number,
): {
  readonly seal: (op: Op) => Promise<string>;
  readonly open: (payload: string) => Promise<Op | { readonly unreadable: true }>;
  /** Drops the log subscription. Call it when the composed exchange is replaced. */
  readonly dispose: () => void;
} {
  const workspace = importWorkspaceKey(workspaceKeyBase64);
  const harvested = new Map<string, CryptoKey>();
  // Invalidated by subscription rather than by comparing log size, because
  // `export` filters and sorts the whole log: reading its length per row made
  // each sealed row cost a sort of everything before it.
  // The in-flight promise, not the resolved map: publish() seals a whole batch
  // with Promise.all, so a rebuild is always racing other callers. Holding the
  // resolved value instead let them read the previous map while the rebuild was
  // still awaiting, which is every operation of a patient created since the
  // last sync — their key had just been minted and the stale map lacked it.
  let cache: Promise<Keys> | undefined;
  let stale = true;
  const unsubscribe = replication.subscribe(() => {
    stale = true;
  });

  async function currentKeys(ws: CryptoKey): Promise<Keys> {
    if (stale || !cache) {
      stale = false;
      const building = keyMapFrom(replication.export({}), ws);
      // A failed rebuild must not be cached as the answer, or every later seal
      // in this session would keep rejecting with it.
      building.catch(() => {
        if (cache === building) cache = undefined;
      });
      cache = building;
    }
    const fromLog = await cache;
    return { workspace: ws, content: (scope) => fromLog.content(scope) ?? harvested.get(scope) };
  }

  return {
    dispose: unsubscribe,

    async seal(op) {
      // Awaited outside any try/catch: a broken workspace key is an
      // infrastructure failure, not a per-row one, and must propagate.
      const ws = await workspace;
      const sealed = await envelopeSeal(op, await currentKeys(ws), epoch, sealedWithFor(op));
      return JSON.stringify(sealed);
    },

    async open(payload) {
      const ws = await workspace;
      try {
        const sealed = JSON.parse(payload) as Sealed;
        const opened = await envelopeOpen(sealed, await currentKeys(ws));
        if (!opened.ok) return { unreadable: true };
        if (opened.op.type === "event" && opened.op.entity.kind === "patientKey") {
          const { wrapped } = opened.op.payload as { readonly wrapped: string };
          harvested.set(opened.op.scope, await unwrapKey(wrapped, ws));
        }
        return opened.op;
      } catch {
        return { unreadable: true };
      }
    },
  };
}

/**
 * A patient's own content key, applied to bytes rather than to operations.
 * Photographs are sealed with it where they are taken, so what is stored and
 * what crosses the wire are the same sealed bytes, and erasing the key leaves
 * every copy of them unreadable.
 */
export type PatientCrypto = {
  seal(patientId: string, bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>>;
  open(patientId: string, sealed: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>>;
  /** Drops the log subscription. */
  dispose(): void;
};

export function createPatientCrypto(
  replication: Engine["replication"],
  workspaceKeyBase64: string,
): PatientCrypto {
  const workspace = importWorkspaceKey(workspaceKeyBase64);
  // The same cache cryptoDeps keeps, for the same reason: a patient registered
  // since the last read has a key the previous map never saw. Held as the
  // in-flight promise so concurrent readers share one rebuild.
  let cache: Promise<Keys> | undefined;
  const unsubscribe = replication.subscribe(() => {
    cache = undefined;
  });

  async function keyFor(patientId: string): Promise<CryptoKey> {
    const ws = await workspace;
    const building = cache ?? keyMapFrom(replication.export({}), ws);
    cache = building;
    // A failed rebuild must not stand as the answer for the rest of the session.
    building.catch(() => {
      if (cache === building) cache = undefined;
    });
    const key = (await building).content(patientId);
    if (key === undefined) throw new Error(`no content key for patient "${patientId}"`);
    return key;
  }

  return {
    dispose: unsubscribe,
    async seal(patientId, bytes) {
      return sealBlob(bytes, await keyFor(patientId));
    },
    async open(patientId, sealed) {
      return openBlob(sealed, await keyFor(patientId));
    },
  };
}
