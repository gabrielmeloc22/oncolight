import { type Engine, type Op, type OpDraft, WORKSPACE } from "@multi-class-crdt/engine";
import {
  open as envelopeOpen,
  seal as envelopeSeal,
  generateKey,
  type Keys,
  type Sealed,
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

/** Mapa de escopo para chave, montado do log numa passada. Só memória. */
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
} {
  const workspace = importWorkspaceKey(workspaceKeyBase64);
  const harvested = new Map<string, CryptoKey>();
  // Keyed by log size, which only ever grows: cheap proof the log hasn't
  // changed since, so a whole pull page doesn't re-derive every patient's
  // key from scratch per row. Key rotation and log compaction both break that
  // premise, since either can change content without changing the count.
  let cache: { readonly size: number; readonly keys: Keys } | undefined;

  async function currentKeys(ws: CryptoKey): Promise<Keys> {
    const ops = replication.export({});
    if (!cache || cache.size !== ops.length) {
      cache = { size: ops.length, keys: await keyMapFrom(ops, ws) };
    }
    const fromLog = cache.keys;
    return { workspace: ws, content: (scope) => fromLog.content(scope) ?? harvested.get(scope) };
  }

  return {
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
