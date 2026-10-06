import type { Op } from "@multi-class-crdt/engine";
import { encoder, type Keys, openBytes, sealBytes } from "./keys.js";

export type Sealed = { readonly opId: string; readonly payload: string };

export type Opened =
  | { readonly ok: true; readonly op: Op }
  | {
      readonly ok: false;
      readonly scope: string;
      readonly reason: "no-content-key" | "id-mismatch";
    };

type SealedWith = "workspace" | "content";

type Envelope = {
  readonly scope: string;
  readonly epoch: number;
  readonly sealedWith: SealedWith;
  readonly inner: string;
};

const decoder = new TextDecoder();

export async function seal(
  op: Op,
  keys: Keys,
  epoch: number,
  sealedWith: SealedWith,
): Promise<Sealed> {
  const scope = op.scope;
  const innerKey = sealedWith === "workspace" ? keys.workspace : keys.content(scope);
  if (innerKey === undefined) {
    throw new Error(`no content key for scope "${scope}"`);
  }
  const inner = await sealBytes(encoder.encode(JSON.stringify(op)), innerKey);

  const envelope: Envelope = { scope, epoch, sealedWith, inner };
  // opId travels in the clear beside payload (apps/mediador dedupes on it), so it's bound
  // here as authenticated data: relabelling it on a stored row invalidates the outer seal.
  const payload = await sealBytes(
    encoder.encode(JSON.stringify(envelope)),
    keys.workspace,
    encoder.encode(op.id),
  );
  return { opId: op.id, payload };
}

export async function open(sealed: Sealed, keys: Keys): Promise<Opened> {
  const outerBytes = await openBytes(sealed.payload, keys.workspace, encoder.encode(sealed.opId));
  const envelope = JSON.parse(decoder.decode(outerBytes)) as Envelope;

  const innerKey =
    envelope.sealedWith === "workspace" ? keys.workspace : keys.content(envelope.scope);
  if (innerKey === undefined) {
    return { ok: false, scope: envelope.scope, reason: "no-content-key" };
  }

  const innerBytes = await openBytes(envelope.inner, innerKey);
  const op = JSON.parse(decoder.decode(innerBytes)) as Op;
  // Only the outer id is authenticated, so a holder of the workspace key could
  // re-envelope one operation's inner seal under another id. Refusing the mismatch
  // stops that row from being imported as an operation it is not.
  if (op.id !== sealed.opId) {
    return { ok: false, scope: envelope.scope, reason: "id-mismatch" };
  }
  return { ok: true, op };
}
