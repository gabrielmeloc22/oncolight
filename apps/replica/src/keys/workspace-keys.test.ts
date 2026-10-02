import { createEngine, type Engine, memoryStore, type Op } from "@multi-class-crdt/engine";
import {
  createPatient,
  registerActor,
  schemaOncoLight,
  updatePatient,
} from "@multi-class-crdt/schema-oncolight";
import { describe, expect, it } from "vitest";
import { commitWithKeys, cryptoDeps, importWorkspaceKey, keyMapFrom } from "./workspace-keys.js";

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

    expect(keys.content("p1")).toBeDefined();
    expect(localStorage.getItem("oncolight.contentKeys")).toBeNull();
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
});
