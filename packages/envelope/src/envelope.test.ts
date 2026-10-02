import type { Op } from "@multi-class-crdt/engine";
import fc from "fast-check";
import { expect, it } from "vitest";
import { open, seal } from "./envelope.js";
import { generateKey, type Keys } from "./keys.js";

async function testKeys(scope: string): Promise<Keys> {
  const workspace = await generateKey();
  const content = await generateKey();
  return { workspace, content: (s) => (s === scope ? content : undefined) };
}

function fakeOp(id: string, scope: string): Op {
  return {
    type: "attribute",
    id: id as never,
    entity: { kind: "test", id: scope },
    scope: scope as never,
    field: "nota",
    value: "paciente estável",
    actor: "enfermeira" as never,
    replica: "replica-1" as never,
    vv: { "replica-1": 1 },
    at: 0,
  };
}

function flipOneByte(payload: string): string {
  const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
  const last = bytes.length - 1;
  bytes[last] = bytes[last]! ^ 0xff;
  return btoa(String.fromCharCode(...bytes));
}

// Excludes fc.jsonValue()'s floats: `toEqual` tells -0 apart from 0, so a generated
// -0 would fail the round-trip assertion on an input the seal/open pair handled correctly.
function jsonLeaf(): fc.Arbitrary<unknown> {
  return fc.oneof(fc.boolean(), fc.integer(), fc.string(), fc.constant(null));
}

function arbitraryOp(): fc.Arbitrary<Op> {
  const base = fc.record({
    id: fc.string({ minLength: 1, maxLength: 8 }),
    scope: fc.string({ minLength: 1, maxLength: 8 }),
    entityId: fc.string({ minLength: 1, maxLength: 8 }),
    actor: fc.string({ minLength: 1, maxLength: 8 }),
    replica: fc.string({ minLength: 1, maxLength: 8 }),
    seq: fc.nat(1000),
    at: fc.nat(),
  });

  const variant = fc.oneof(
    fc.record({
      type: fc.constant<"event">("event"),
      payload: fc.dictionary(fc.string(), jsonLeaf()),
    }),
    fc.record({
      type: fc.constant<"attribute">("attribute"),
      field: fc.string({ minLength: 1 }),
      value: jsonLeaf(),
    }),
    fc.record({
      type: fc.constant<"amendment">("amendment"),
      target: fc.string({ minLength: 1 }),
      payload: fc.oneof(
        fc.record({ replaces: fc.dictionary(fc.string(), jsonLeaf()) }),
        fc.record({ retracts: fc.record({ reason: fc.string() }) }),
      ),
    }),
    fc.record({
      type: fc.constant<"fusion">("fusion"),
      absorbs: fc.record({ kind: fc.string({ minLength: 1 }), id: fc.string({ minLength: 1 }) }),
    }),
  );

  return fc.tuple(base, variant).map(
    ([b, v]) =>
      ({
        ...v,
        id: b.id as never,
        entity: { kind: "test", id: b.entityId },
        scope: b.scope as never,
        actor: b.actor as never,
        replica: b.replica as never,
        vv: { [b.replica]: b.seq },
        at: b.at,
      }) as Op,
  );
}

it("seals and opens, round trip", async () => {
  const keys = await testKeys("patient-1");
  const op = fakeOp("op-1", "patient-1");

  const sealed = await seal(op, keys, 1, "content");
  const opened = await open(sealed, keys);

  expect(opened.ok).toBe(true);
  expect(opened.ok && opened.op).toEqual(op);
});

it("puts nothing readable outside the seal", async () => {
  const keys = await testKeys("patient-1");
  const sealed = await seal(fakeOp("op-1", "patient-1"), keys, 1, "content");

  // The id is the only thing left in the clear; neither scope, content nor author appear.
  expect(sealed.payload).not.toContain("patient-1");
  expect(sealed.payload).not.toContain("enfermeira");
});

it("refuses a payload with a single byte changed", async () => {
  const keys = await testKeys("patient-1");
  const sealed = await seal(fakeOp("op-1", "patient-1"), keys, 1, "content");
  const flipped = { ...sealed, payload: flipOneByte(sealed.payload) };

  await expect(open(flipped, keys)).rejects.toThrow();
});

it("reports the scope when the content key is gone, instead of failing as corruption", async () => {
  const keys = await testKeys("patient-1");
  const sealed = await seal(fakeOp("op-1", "patient-1"), keys, 1, "content");

  const withoutContent: Keys = { workspace: keys.workspace, content: () => undefined };
  const opened = await open(sealed, withoutContent);

  expect(opened).toEqual({ ok: false, scope: "patient-1", reason: "no-content-key" });
});

it("the caller's choice of sealedWith is what makes a key-distribution operation openable", async () => {
  // Scoped to the patient whose key it carries — same as any other op for that
  // patient. No content key exists for that scope yet: it's the thing being distributed.
  const op = fakeOp("op-1", "patient-1");
  const keys: Keys = { workspace: await generateKey(), content: () => undefined };

  // Sealing it under the content key would be unopenable: that key doesn't exist
  // until this very operation delivers it. Fail loudly instead of producing it.
  await expect(seal(op, keys, 1, "content")).rejects.toThrow();

  // Sealed under the workspace key instead, it round-trips normally.
  const opened = await open(await seal(op, keys, 1, "workspace"), keys);
  expect(opened.ok && opened.op).toEqual(op);
});

it("round-trips any operation", async () => {
  await fc.assert(
    fc.asyncProperty(arbitraryOp(), async (op) => {
      const keys = await testKeys(op.scope);
      const opened = await open(await seal(op, keys, 1, "content"), keys);
      expect(opened.ok && opened.op).toEqual(op);
    }),
    { numRuns: 200 },
  );
});
