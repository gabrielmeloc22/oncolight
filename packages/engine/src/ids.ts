declare const brand: unique symbol;
type Brand<T, B> = T & { readonly [brand]: B };

export type OpId = Brand<string, "OpId">;
export type ActorId = Brand<string, "ActorId">;
export type ReplicaId = Brand<string, "ReplicaId">;
export type EntityId = string;

export const WORKSPACE = "__workspace__";
export type Scope = EntityId | typeof WORKSPACE;

export type EntityRef = { readonly kind: string; readonly id: EntityId };

const HEX = "0123456789abcdef" as const;

/** 128 random bits, opaque; never derived from domain data. */
export function newOpId(): OpId {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += HEX[b >> 4]! + HEX[b & 15]!;
  return out as OpId;
}

export function sameEntity(a: EntityRef, b: EntityRef): boolean {
  return a.kind === b.kind && a.id === b.id;
}

export function entityKey(e: EntityRef): string {
  return `${e.kind}/${e.id}`;
}
