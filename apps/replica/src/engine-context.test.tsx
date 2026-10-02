import { actorNames, createPatient } from "@multi-class-crdt/schema-oncolight";
import { render, screen } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { Vault } from "./auth/vault.js";
import { EngineProvider, useProjection, useRecord, useReplication } from "./engine-context.js";
import { deleteDatabase } from "./storage/dexie.js";

const vault: Vault = {
  actorId: "actor-1",
  actorName: "Ana",
  workspaceKey: btoa("w".repeat(32)),
  epoch: 0,
};

function ActorName() {
  const names = useProjection(actorNames());
  return <p>{names.get("actor-1") ?? "não registrado"}</p>;
}

// Drives a commit through the real `useRecord()` facet, then reads the
// replication log directly — proving minting is on the production path,
// not just something a test fixture happens to also do.
function MintsOnCreate() {
  const record = useRecord();
  const replication = useReplication();
  const [summary, setSummary] = useState("pendente");

  useEffect(() => {
    record.commit(createPatient("p1", { name: "Teste" })).then(() => {
      const ops = replication.export({});
      const key = ops.find((o) => o.entity.kind === "patientKey");
      const clinical = ops.filter((o) => o.scope === "p1" && o.entity.kind !== "patientKey");
      const minted =
        key !== undefined &&
        clinical.length > 0 &&
        clinical.every((c) => key.vv[key.replica]! < (c.vv[c.replica] ?? 0));
      setSummary(minted ? "mintou" : "não mintou");
    });
  }, [record, replication]);

  return <p>{summary}</p>;
}

describe("EngineProvider", () => {
  afterEach(async () => {
    await deleteDatabase();
  });

  it("registers the actor on first access, so the log can later name who wrote", async () => {
    render(
      <EngineProvider vault={vault}>
        <ActorName />
      </EngineProvider>,
    );

    expect(await screen.findByText("Ana")).toBeDefined();
  });

  it("mints a patient's content key through the real composition root, not a test double", async () => {
    render(
      <EngineProvider vault={vault}>
        <MintsOnCreate />
      </EngineProvider>,
    );

    expect(await screen.findByText("mintou")).toBeDefined();
  });
});
