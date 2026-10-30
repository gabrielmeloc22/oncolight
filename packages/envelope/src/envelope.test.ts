import type { IdentityVerdict, Op } from "@multi-class-crdt/engine";
import fc from "fast-check";
import { expect, it } from "vitest";
import { open, seal } from "./envelope.js";
import { generateKey, type Keys, openBytes, sealBytes } from "./keys.js";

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

function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(out);
}

function flipOneByte(payload: string): string {
  const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
  const last = bytes.length - 1;
  bytes[last] = bytes[last]! ^ 0xff;
  return toBase64(bytes);
}

// JSON has no -0 (`JSON.stringify(-0) === "0"`, and `toEqual` tells -0 apart from 0), so
// that one value is excluded; everything else JSON can carry — nesting, fractional numbers
// (session doses, wavelengths) — stays, since those are exactly what an `Op` payload holds.
function jsonLeaf(): fc.Arbitrary<unknown> {
  return fc.oneof(
    fc.boolean(),
    fc.integer(),
    fc.double({ noNaN: true, noDefaultInfinity: true }).filter((n) => !Object.is(n, -0)),
    fc.string(),
    fc.constant(null),
  );
}

function jsonValue(): fc.Arbitrary<unknown> {
  return fc.oneof(jsonLeaf(), fc.array(jsonLeaf()), fc.dictionary(fc.string(), jsonLeaf()));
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
      payload: fc.dictionary(fc.string(), jsonValue()),
    }),
    fc.record({
      type: fc.constant<"attribute">("attribute"),
      field: fc.string({ minLength: 1 }),
      value: jsonValue(),
    }),
    fc.record({
      type: fc.constant<"amendment">("amendment"),
      target: fc.string({ minLength: 1 }),
      payload: fc.oneof(
        fc.record({ replaces: fc.dictionary(fc.string(), jsonValue()) }),
        fc.record({ retracts: fc.record({ reason: fc.string() }) }),
      ),
    }),
    fc.record({
      type: fc.constant<"identity">("identity"),
      absorbs: fc.record({ kind: fc.string({ minLength: 1 }), id: fc.string({ minLength: 1 }) }),
      verdict: fc.constantFrom<IdentityVerdict>("same", "distinct"),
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

  expect(sealed.opId).toBe(op.id);
  expect(opened.ok).toBe(true);
  expect(opened.ok && opened.op).toEqual(op);
});

it("puts nothing readable outside the seal", async () => {
  const keys = await testKeys("patient-1");
  const sealed = await seal(fakeOp("op-1", "patient-1"), keys, 1, "content");

  // Decoded, not the base64 itself — base64 hides a substring without encrypting it.
  const raw = atob(sealed.payload);
  expect(raw).not.toContain("patient-1");
  expect(raw).not.toContain("enfermeira");
});

it("cannot be opened with a different workspace key", async () => {
  const keys = await testKeys("patient-1");
  const sealed = await seal(fakeOp("op-1", "patient-1"), keys, 1, "content");
  const stranger: Keys = { workspace: await generateKey(), content: keys.content };

  await expect(open(sealed, stranger)).rejects.toThrow();
});

it("never reuses a nonce", async () => {
  const keys = await testKeys("patient-1");
  const op = fakeOp("op-1", "patient-1");

  const a = await seal(op, keys, 1, "content");
  const b = await seal(op, keys, 1, "content");

  // The nonce is the first 12 bytes; identical plaintext must not produce an identical prefix.
  expect(atob(a.payload).slice(0, 12)).not.toBe(atob(b.payload).slice(0, 12));
});

it("refuses a payload with a single byte changed", async () => {
  const keys = await testKeys("patient-1");
  const sealed = await seal(fakeOp("op-1", "patient-1"), keys, 1, "content");
  const flipped = { ...sealed, payload: flipOneByte(sealed.payload) };

  const error = await open(flipped, keys).then(
    () => undefined,
    (e: Error) => e,
  );
  // Not just "something threw" — the Web Crypto tag check, not a JSON parse error.
  expect(error?.name).toBe("OperationError");
});

it("refuses a payload whose opId was swapped for another valid one", async () => {
  const keys = await testKeys("patient-1");
  const sealed = await seal(fakeOp("op-1", "patient-1"), keys, 1, "content");
  const relabeled = { ...sealed, opId: "some-other-op-id" };

  await expect(open(relabeled, keys)).rejects.toThrow();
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
    fc.asyncProperty(
      arbitraryOp(),
      fc.constantFrom<"workspace" | "content">("workspace", "content"),
      async (op, sealedWith) => {
        const keys = await testKeys(op.scope);
        const sealed = await seal(op, keys, 1, sealedWith);
        const opened = await open(sealed, keys);
        expect(sealed.opId).toBe(op.id);
        expect(opened.ok && opened.op).toEqual(op);
      },
    ),
    { numRuns: 200 },
  );
});

it("refuses a row whose inner operation is not the one the outer id names", async () => {
  const keys = await testKeys("p1");
  const real = await seal(fakeOp("op-a", "p1"), keys, 0, "content");

  // The outer seal authenticates opId, so a forger cannot simply relabel a row.
  // It can rebuild the envelope around another operation's inner seal and bind the
  // new id properly. The mediador dedupes on the outer id, so without this check the
  // receiver would import "op-a" a second time and never see "op-b" at all.
  const outer = JSON.parse(
    new TextDecoder().decode(
      await openBytes(real.payload, keys.workspace, new TextEncoder().encode(real.opId)),
    ),
  ) as { readonly inner: string; readonly scope: string; readonly epoch: number };
  const forged = await sealBytes(
    new TextEncoder().encode(JSON.stringify({ ...outer, sealedWith: "content" })),
    keys.workspace,
    new TextEncoder().encode("op-b"),
  );

  const opened = await open({ opId: "op-b", payload: forged }, keys);

  expect(opened.ok).toBe(false);
  expect(opened.ok === false && opened.reason).toBe("id-mismatch");
  expect((await open(real, keys)).ok).toBe(true);
});
