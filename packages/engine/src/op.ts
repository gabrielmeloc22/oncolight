import type { ActorId, EntityRef, OpId, ReplicaId, Scope } from "./ids.js";
import type { VersionVector } from "./vv.js";

/** Metadata only the engine may stamp. The UI never supplies it. */
type Stamp = {
  readonly id: OpId;
  readonly actor: ActorId;
  readonly replica: ReplicaId;
  readonly vv: VersionVector;
  /** Display only — never used for merge ordering or conflict resolution. */
  readonly at: number;
};

type EntityScope = {
  readonly entity: EntityRef;
  readonly scope: Scope;
};

export type EventDraft = EntityScope & {
  readonly type: "event";
  readonly payload: Readonly<Record<string, unknown>>;
};

export type AttributeDraft = EntityScope & {
  readonly type: "attribute";
  readonly field: string;
  readonly value: unknown;
};

export type AmendmentBody =
  | { readonly replaces: Readonly<Record<string, unknown>> }
  | { readonly retracts: { readonly reason: string } };

export type AmendmentDraft = EntityScope & {
  readonly type: "amendment";
  readonly target: OpId;
  readonly payload: AmendmentBody;
};

export type IdentityVerdict = "same" | "distinct";

/** The only operation pointing at two entities: a human's decision about whether they are one. */
export type IdentityDraft = EntityScope & {
  readonly type: "identity";
  /** Under `"same"`, `entity` survives and `absorbs` folds into it; under `"distinct"`, the two are just the pair. */
  readonly absorbs: EntityRef;
  readonly verdict: IdentityVerdict;
};

export type OpDraft = EventDraft | AttributeDraft | AmendmentDraft | IdentityDraft;

export type EventOp = EventDraft & Stamp;
export type AttributeOp = AttributeDraft & Stamp;
export type AmendmentOp = AmendmentDraft & Stamp;
export type IdentityOp = IdentityDraft & Stamp;

export type Op = EventOp | AttributeOp | AmendmentOp | IdentityOp;
export type OpType = Op["type"];

export function event(
  entity: EntityRef,
  scope: Scope,
  payload: Readonly<Record<string, unknown>>,
): EventDraft {
  return { type: "event", entity, scope, payload };
}

export function attribute(
  entity: EntityRef,
  scope: Scope,
  field: string,
  value: unknown,
): AttributeDraft {
  return { type: "attribute", entity, scope, field, value };
}

export function amend(
  entity: EntityRef,
  scope: Scope,
  target: OpId,
  payload: AmendmentBody,
): AmendmentDraft {
  return { type: "amendment", entity, scope, target, payload };
}

export function decideIdentity(
  entity: EntityRef,
  scope: Scope,
  absorbs: EntityRef,
  verdict: IdentityVerdict,
): IdentityDraft {
  return { type: "identity", entity, scope, absorbs, verdict };
}

export function isRetraction(op: AmendmentOp | AmendmentDraft): boolean {
  return "retracts" in op.payload;
}
