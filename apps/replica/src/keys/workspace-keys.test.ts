import { createEngine, type Engine, memoryStore, type Op } from "@multi-class-crdt/engine";
import { open as envelopeOpen, seal as envelopeSeal } from "@multi-class-crdt/envelope";
import {
  createPatient,
  registerActor,
  schemaOncoLight,
  updatePatient,
} from "@multi-class-crdt/schema-oncolight";
import { describe, expect, it } from "vitest";
import {
  commitWithKeys,
  cryptoDeps,
  exportWorkspaceKey,
  importWorkspaceKey,
  keyMapFrom,
} from "./workspace-keys.js";

const WORKSPACE_KEY = btoa("w".repeat(32));

async function replicaWith(replica = "aparelho-1"): Promise<Engine> {
  return createEngine({
    store: memoryStore(),
    schema: schemaOncoLight,
    actor: "ana" as never,
    replica: replica as never,
  });
}

describe("commitWithKeys", () => {
  it("gives the key operation a lower sequence than any clinical operation for that patient", async () => {
    const engine = await replicaWith();

    await commitWithKeys(engine, WORKSPACE_KEY, createPatient("p1", { name: "Teste" }));

    const ops = engine.replication.export({});
    const key = ops.find((o) => o.entity.kind === "patientKey")!;
    const clinical = ops.filter((o) => o.scope === "p1" && o.entity.kind !== "patientKey");

    expect(clinical.length).toBeGreaterThan(0);
    for (const c of clinical) expect(key.vv[key.replica]).toBeLessThan(c.vv[c.replica]!);
  });

  it("mints only once for a patient that already has a key", async () => {
    const engine = await replicaWith();
    await commitWithKeys(engine, WORKSPACE_KEY, createPatient("p1", { name: "Teste" }));

    await commitWithKeys(engine, WORKSPACE_KEY, updatePatient("p1", { name: "Teste Dois" }));

    const keyOps = engine.replication.export({}).filter((o) => o.entity.kind === "patientKey");
    expect(keyOps).toHaveLength(1);
  });

  it("never mints a key for the reserved workspace scope", async () => {
    const engine = await replicaWith();

    await commitWithKeys(engine, WORKSPACE_KEY, registerActor("actor-1", "Ana"));

    const keyOps = engine.replication.export({}).filter((o) => o.entity.kind === "patientKey");
    expect(keyOps).toHaveLength(0);
  });
});

describe("keyMapFrom", () => {
  it("derives every content key from the log alone", async () => {
    const engine = await replicaWith();
    await commitWithKeys(engine, WORKSPACE_KEY, createPatient("p1", { name: "Teste" }));
    const ops = engine.replication.export({});
    const workspace = await importWorkspaceKey(WORKSPACE_KEY);

    const keys = await keyMapFrom(ops, workspace);
    const key = keys.content("p1");

    // A real, usable AES-GCM key — not merely truthy, which a still-wrapped
    // ciphertext string would also be.
    expect(key?.algorithm).toEqual({ name: "AES-GCM", length: 256 });
    // Round-trips the patient's own clinical op under the derived key.
    const clinicalOp = ops.find((o) => o.entity.kind !== "patientKey")!;
    const opened = await envelopeOpen(await envelopeSeal(clinicalOp, keys, 0, "content"), keys);
    expect(opened).toEqual({ ok: true, op: clinicalOp });

    expect(localStorage.length).toBe(0);
  });
});

describe("exportWorkspaceKey", () => {
  it("round-trips the exact raw bytes a joining device unwraps", async () => {
    const workspace = await importWorkspaceKey(WORKSPACE_KEY);

    expect(await exportWorkspaceKey(workspace)).toBe(WORKSPACE_KEY);
  });

  it("is not a constant: a different key exports differently", async () => {
    const other = await importWorkspaceKey(btoa("z".repeat(32)));

    expect(await exportWorkspaceKey(other)).not.toBe(WORKSPACE_KEY);
  });
});

describe("cryptoDeps", () => {
  it("seals a workspace-scoped operation under the workspace key, not a nonexistent content key", async () => {
    const engine = await replicaWith();
    await engine.record.commit(registerActor("actor-1", "Ana"));
    const [op] = engine.replication.export({});
    const { seal, open } = cryptoDeps(engine.replication, WORKSPACE_KEY, 0);

    const opened = await open(await seal(op!));

    expect(opened).toEqual(op);
  });

  it("opens a clinical row sealed with the content key its own key-distribution row just delivered, in the same page", async () => {
    const sender = await replicaWith("aparelho-2");
    await commitWithKeys(sender, WORKSPACE_KEY, createPatient("p1", { name: "Beatriz" }));
    const { seal } = cryptoDeps(sender.replication, WORKSPACE_KEY, 0);
    // One page, in the order a real pull would deliver them: the key first.
    const sealedRows = await Promise.all(sender.replication.export({}).map((op) => seal(op)));

    // The receiver never imports anything — the key is only available through the page itself.
    const receiver = await replicaWith("aparelho-1");
    const { open } = cryptoDeps(receiver.replication, WORKSPACE_KEY, 0);

    const opened: Op[] = [];
    for (const row of sealedRows) {
      const result = await open(row);
      expect("unreadable" in result).toBe(false);
      if (!("unreadable" in result)) opened.push(result);
    }

    expect(opened.some((o) => o.entity.kind === "patient")).toBe(true);
  });

  it("reports a clinical row as unreadable when its content key was never delivered", async () => {
    const sender = await replicaWith("aparelho-2");
    await commitWithKeys(sender, WORKSPACE_KEY, createPatient("p1", { name: "Beatriz" }));
    const clinicalOp = sender.replication.export({}).find((o) => o.entity.kind !== "patientKey")!;
    const { seal } = cryptoDeps(sender.replication, WORKSPACE_KEY, 0);
    const row = await seal(clinicalOp);

    const receiver = await replicaWith("aparelho-1");
    const { open } = cryptoDeps(receiver.replication, WORKSPACE_KEY, 0);

    expect(await open(row)).toEqual({ unreadable: true });
  });

  it("reports a garbled payload as unreadable instead of throwing", async () => {
    const engine = await replicaWith();
    const { open } = cryptoDeps(engine.replication, WORKSPACE_KEY, 0);

    expect(await open("not valid json at all")).toEqual({ unreadable: true });
  });

  it("resolves a scope's key from the log, even when an earlier harvest disagrees", async () => {
    const a = await replicaWith("aparelho-1");
    await commitWithKeys(a, WORKSPACE_KEY, createPatient("p1", { name: "Ana" }));
    const aKeyOp = a.replication.export({}).find((o) => o.entity.kind === "patientKey")!;

    const { seal, open } = cryptoDeps(a.replication, WORKSPACE_KEY, 0);
    // Harvests a's own key via a round trip, exactly as a real pull would.
    await open(await seal(aKeyOp));

    // b independently creates the same patient id before ever syncing — the
    // hole the review found: two key operations now exist for scope "p1".
    const b = await replicaWith("aparelho-2");
    await commitWithKeys(b, WORKSPACE_KEY, createPatient("p1", { name: "Beatriz" }));
    const bKeyOp = b.replication.export({}).find((o) => o.entity.kind === "patientKey")!;
    // b's replica id sorts after a's, so once imported it is the log's own resolution.
    await a.replication.import([bKeyOp]);

    const clinicalUnderB = b.replication.export({}).find((o) => o.entity.kind !== "patientKey")!;
    const { seal: sealForB } = cryptoDeps(b.replication, WORKSPACE_KEY, 0);
    const row = await sealForB(clinicalUnderB);

    // If the stale harvest won instead of the log, this would be unreadable.
    expect(await open(row)).toEqual(clinicalUnderB);
  });

  it("rebuilds the key map when the log changes, not only once per instance", async () => {
    const engine = await replicaWith();
    await commitWithKeys(engine, WORKSPACE_KEY, createPatient("p1", { name: "Um" }));
    const { seal } = cryptoDeps(engine.replication, WORKSPACE_KEY, 0);
    const firstClinical = engine.replication
      .export({})
      .find((o) => o.entity.kind !== "patientKey")!;
    await seal(firstClinical);

    // Minted after the first seal() call — a second patient the same instance has never seen.
    await commitWithKeys(engine, WORKSPACE_KEY, createPatient("p2", { name: "Dois" }));
    const secondClinical = engine.replication
      .export({})
      .find((o) => o.scope === "p2" && o.entity.kind !== "patientKey")!;

    await expect(seal(secondClinical)).resolves.toBeDefined();
  });

  it("seals a whole batch concurrently against the key map as it is now, not the one from before the mint", async () => {
    const engine = await replicaWith();
    await engine.record.commit(registerActor("actor-1", "Ana"));
    const { seal } = cryptoDeps(engine.replication, WORKSPACE_KEY, 0);
    // One seal first, so a key map is already cached from before any patient existed.
    const [workspaceOp] = engine.replication.export({});
    if (!workspaceOp) throw new Error("expected the actor registration in the log");
    await seal(workspaceOp);

    await commitWithKeys(
      engine,
      WORKSPACE_KEY,
      createPatient("p1", { name: "Ana", diagnosis: "LLA", recordNumber: "0001" }),
    );
    const clinical = engine.replication
      .export({})
      .filter((o) => o.scope === "p1" && o.entity.kind !== "patientKey");
    expect(clinical.length).toBeGreaterThan(1);

    // publish() seals its batch with Promise.all, so every one of these races the
    // rebuild the first of them started. Sealing them one at a time hides it.
    await expect(Promise.all(clinical.map((op) => seal(op)))).resolves.toHaveLength(
      clinical.length,
    );
  });

  it("propagates a broken workspace key on open, instead of reporting every row unreadable", async () => {
    const engine = await replicaWith();
    const { open } = cryptoDeps(engine.replication, "chave-fake", 0);

    await expect(open("irrelevant-payload")).rejects.toThrow();
  });

  it("propagates a broken workspace key on seal", async () => {
    const engine = await replicaWith();
    await engine.record.commit(registerActor("actor-1", "Ana"));
    const [op] = engine.replication.export({});
    const { seal } = cryptoDeps(engine.replication, "chave-fake", 0);

    await expect(seal(op!)).rejects.toThrow();
  });
});
