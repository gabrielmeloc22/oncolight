import { createEngine, memoryStore } from "@multi-class-crdt/engine";
import { describe, expect, it } from "vitest";
import { createPatient, updatePatient } from "./intents.js";
import { patientAudit, patientProfile } from "./projections.js";
import { schemaOncoLight } from "./schema.js";

function engineAs(actor: string, replica: string) {
  return createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: actor as never,
    replica: replica as never,
  });
}

// Resolving is a fresh write with causal knowledge of both competitors, never a delete:
// its version vector dominates them, so the maximal set collapses on its own.
describe("resolving a value divergence", () => {
  it("commits a new write that clears the divergence and becomes what projects", async () => {
    const a = await engineAs("ana", "aparelho-1");
    await a.record.commit(createPatient("p1", { name: "Ana" }));
    await a.record.commit(updatePatient("p1", { diagnosis: "LLA" }));

    // A second replica that never saw `a`'s write — a genuine, causally-independent conflict.
    const b = await engineAs("bruna", "aparelho-2");
    await b.record.commit(updatePatient("p1", { diagnosis: "LMA" }));

    await a.replication.import(b.replication.export({}));
    expect(a.replication.divergences()).toHaveLength(1);

    await a.record.commit(updatePatient("p1", { diagnosis: "Leucemia mieloide aguda" }));

    expect(a.replication.divergences()).toEqual([]);
    expect(a.record.select(patientProfile("p1")).get()?.diagnosis).toBe(
      "Leucemia mieloide aguda",
    );
  });

  it("keeps the losing write in the log, still reachable in the audit trail", async () => {
    const a = await engineAs("ana", "aparelho-1");
    await a.record.commit(createPatient("p1", { name: "Ana" }));
    await a.record.commit(updatePatient("p1", { diagnosis: "LLA" }));
    const losingOp = a.replication
      .export({})
      .find((op) => op.type === "attribute" && op.field === "diagnosis");
    if (!losingOp) throw new Error("expected the diagnosis write to be in the log");

    const b = await engineAs("bruna", "aparelho-2");
    await b.record.commit(updatePatient("p1", { diagnosis: "LMA" }));
    await a.replication.import(b.replication.export({}));

    await a.record.commit(updatePatient("p1", { diagnosis: "Leucemia mieloide aguda" }));

    const entries = a.record.select(patientAudit("p1")).get();
    const survivor = entries.find((entry) => entry.opId === losingOp.id);
    expect(survivor).toBeDefined();
    expect(survivor?.retracted).toBe(false);
  });

  it("is closed under itself: two independent resolutions diverge, and that too converges", async () => {
    const a = await engineAs("ana", "aparelho-1");
    await a.record.commit(createPatient("p1", { name: "Ana" }));
    await a.record.commit(updatePatient("p1", { diagnosis: "LLA" }));

    const b = await engineAs("bruna", "aparelho-2");
    await b.record.commit(updatePatient("p1", { diagnosis: "LMA" }));

    // Both replicas learn of the first divergence before either resolves it.
    await a.replication.import(b.replication.export({}));
    await b.replication.import(a.replication.export({}));
    expect(a.replication.divergences()).toHaveLength(1);
    expect(b.replication.divergences()).toHaveLength(1);

    // Each resolves on its own, neither seeing the other's choice yet.
    const knownToA = new Set(a.replication.export({}).map((op) => op.id));
    const knownToB = new Set(b.replication.export({}).map((op) => op.id));
    await a.record.commit(updatePatient("p1", { diagnosis: "LMC (escolha de Ana)" }));
    await b.record.commit(updatePatient("p1", { diagnosis: "LMC (escolha de Bruna)" }));
    const resolutionByA = a.replication.export({}).find((op) => !knownToA.has(op.id));
    const resolutionByB = b.replication.export({}).find((op) => !knownToB.has(op.id));
    if (!resolutionByA || !resolutionByB) throw new Error("expected both resolutions to exist");

    // From `a` alone, nothing looks wrong yet — the second conflict isn't visible until sync.
    expect(a.replication.divergences()).toEqual([]);

    await a.replication.import(b.replication.export(a.replication.vv()));

    // A fresh divergence, strictly between the two resolutions — the original pair is gone,
    // not lingering underneath.
    const [second] = a.replication.divergences();
    expect(a.replication.divergences()).toHaveLength(1);
    expect([...second!.ops].sort()).toEqual([resolutionByA.id, resolutionByB.id].sort());

    // That divergence is itself resolvable, by the same mechanism, converging to zero.
    await a.record.commit(updatePatient("p1", { diagnosis: "Leucemia mieloide crônica" }));
    expect(a.replication.divergences()).toEqual([]);

    await b.replication.import(a.replication.export(b.replication.vv()));
    expect(b.replication.divergences()).toEqual([]);
    expect(a.record.select(patientProfile("p1")).get()?.diagnosis).toBe(
      "Leucemia mieloide crônica",
    );
    expect(b.record.select(patientProfile("p1")).get()?.diagnosis).toBe(
      "Leucemia mieloide crônica",
    );
  });
});
