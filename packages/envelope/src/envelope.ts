import type { Op } from "@multi-class-crdt/engine";
import { type Keys, openBytes, sealBytes } from "./keys.js";

export type Sealed = { readonly opId: string; readonly payload: string };

export type Opened =
  | { readonly ok: true; readonly op: Op }
  | { readonly ok: false; readonly scope: string; readonly reason: "no-content-key" };

type SealedWith = "workspace" | "content";

type Envelope = {
  readonly scope: string;
  readonly epoch: number;
  readonly sealedWith: SealedWith;
  readonly inner: string;
};

// Mirrors `WORKSPACE` in packages/engine/src/ids.ts. Kept as a literal, not an
// import, so this package stays free of a runtime dependency on the engine.
const WORKSPACE_SCOPE = "__workspace__";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export async function seal(op: Op, keys: Keys, epoch: number): Promise<Sealed> {
  const scope = op.scope;
  const sealedWith: SealedWith = scope === WORKSPACE_SCOPE ? "workspace" : "content";
  const innerKey = sealedWith === "workspace" ? keys.workspace : keys.content(scope);
  if (innerKey === undefined) {
    throw new Error(`no content key for scope "${scope}"`);
  }
  const inner = await sealBytes(encoder.encode(JSON.stringify(op)), innerKey);

  const envelope: Envelope = { scope, epoch, sealedWith, inner };
  const payload = await sealBytes(encoder.encode(JSON.stringify(envelope)), keys.workspace);
  return { opId: op.id, payload };
}

export async function open(sealed: Sealed, keys: Keys): Promise<Opened> {
  const outerBytes = await openBytes(sealed.payload, keys.workspace);
  const envelope = JSON.parse(decoder.decode(outerBytes)) as Envelope;

  const innerKey =
    envelope.sealedWith === "workspace" ? keys.workspace : keys.content(envelope.scope);
  if (innerKey === undefined) {
    return { ok: false, scope: envelope.scope, reason: "no-content-key" };
  }

  const innerBytes = await openBytes(envelope.inner, innerKey);
  const op = JSON.parse(decoder.decode(innerBytes)) as Op;
  return { ok: true, op };
}
