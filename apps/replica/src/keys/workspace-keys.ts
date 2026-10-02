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
 * session. A key-distribution row opens before its own import, so its key is
 * harvested straight off the opened op — the only way a patient and the first
 * clinical write about them can share a pull page.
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

  async function currentKeys(): Promise<Keys> {
    const ws = await workspace;
    const fromLog = await keyMapFrom(replication.export({}), ws);
    return { workspace: ws, content: (scope) => harvested.get(scope) ?? fromLog.content(scope) };
  }

  return {
    async seal(op) {
      const sealed = await envelopeSeal(op, await currentKeys(), epoch, sealedWithFor(op));
      return JSON.stringify(sealed);
    },

    async open(payload) {
      try {
        const sealed = JSON.parse(payload) as Sealed;
        const opened = await envelopeOpen(sealed, await currentKeys());
        if (!opened.ok) return { unreadable: true };
        if (opened.op.type === "event" && opened.op.entity.kind === "patientKey") {
          const { wrapped } = opened.op.payload as { readonly wrapped: string };
          harvested.set(opened.op.scope, await unwrapKey(wrapped, await workspace));
        }
        return opened.op;
      } catch {
        return { unreadable: true };
      }
    },
  };
}
