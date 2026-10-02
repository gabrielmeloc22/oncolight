import { actorNames } from "@multi-class-crdt/schema-oncolight";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Vault } from "./auth/vault.js";
import { EngineProvider, useProjection } from "./engine-context.js";
import { deleteDatabase } from "./storage/dexie.js";

const vault: Vault = {
  actorId: "actor-1",
  actorName: "Ana",
  workspaceKey: "chave-fake",
  epoch: 0,
};

function ActorName() {
  const names = useProjection(actorNames());
  return <p>{names.get("actor-1") ?? "não registrado"}</p>;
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
});
