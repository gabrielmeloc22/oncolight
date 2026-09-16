import { beforeEach, describe, expect, it } from "vitest";
import { renameReplica, replicaName, thisReplicaId } from "./identity.js";

describe("thisReplicaId", () => {
  beforeEach(() => localStorage.clear());

  it("generates an opaque identifier on first call", () => {
    expect(thisReplicaId()).toMatch(/^[0-9a-f]{32}$/);
  });

  it("is stable across calls: one device, one replica", () => {
    expect(thisReplicaId()).toBe(thisReplicaId());
  });

  it("is not derived from anything about the user", () => {
    const first = thisReplicaId();
    localStorage.clear();
    expect(thisReplicaId()).not.toBe(first);
  });
});

describe("replica name", () => {
  beforeEach(() => localStorage.clear());

  it("has a readable default", () => {
    expect(replicaName()).toBe("Este aparelho");
  });

  it("can be renamed, because the gaps screen needs to name devices", () => {
    renameReplica("Enfermaria 02");
    expect(replicaName()).toBe("Enfermaria 02");
  });
});
