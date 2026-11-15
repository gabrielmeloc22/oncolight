import type { Engine, Projection } from "@multi-class-crdt/engine";
import { createEngine } from "@multi-class-crdt/engine";
import {
  actorNames,
  deviceNames,
  registerActor,
  registerDevice,
  schemaOncoLight,
} from "@multi-class-crdt/schema-oncolight";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { Vault } from "./auth/vault.js";
import { thisReplicaId } from "./identity.js";
import { commitWithKeys, createPatientCrypto, type PatientCrypto } from "./keys/workspace-keys.js";
import { dexieStore } from "./storage/dexie.js";
import { guessDeviceName } from "./ui/device-name.js";

const Ctx = createContext<Engine | undefined>(undefined);
const CryptoCtx = createContext<PatientCrypto | undefined>(undefined);

export function EngineProvider({ vault, children }: { vault: Vault; children: ReactNode }) {
  const [engine, setEngine] = useState<Engine>();

  useEffect(() => {
    let alive = true;
    createEngine({
      store: dexieStore(),
      schema: schemaOncoLight,
      actor: vault.actorId as never,
      replica: thisReplicaId(),
    }).then(async (e) => {
      // Mints a patient's content key at commit, never at publish — see keys/workspace-keys.ts.
      const wrapped: Engine = {
        ...e,
        record: { ...e.record, commit: (drafts) => commitWithKeys(e, vault.workspaceKey, drafts) },
      };
      // First access for this actor id: the vault knows the name, the log doesn't yet.
      if (!wrapped.record.select(actorNames()).get().has(vault.actorId)) {
        await wrapped.record.commit(registerActor(vault.actorId, vault.actorName));
      }
      // Same for the device, so the audit trail can name it instead of showing an id.
      const replica = thisReplicaId();
      if (!wrapped.record.select(deviceNames()).get().has(replica)) {
        await wrapped.record.commit(registerDevice(replica, guessDeviceName()));
      }
      if (alive) setEngine(wrapped);
    });
    return () => {
      alive = false;
    };
  }, [vault.actorId, vault.actorName, vault.workspaceKey]);

  // Built once the engine exists, since the patient keys are read from its log.
  const patientCrypto = useMemo(
    () => (engine ? createPatientCrypto(engine.replication, vault.workspaceKey) : undefined),
    [engine, vault.workspaceKey],
  );
  useEffect(() => patientCrypto?.dispose, [patientCrypto]);

  if (!engine) return <p className="p-6 text-text-muted">Abrindo registro...</p>;
  return (
    <Ctx.Provider value={engine}>
      <CryptoCtx.Provider value={patientCrypto}>{children}</CryptoCtx.Provider>
    </Ctx.Provider>
  );
}

/** Injects an already-ready engine. Test only: it does not mount storage. */
export function EngineTestProvider({
  engine,
  crypto,
  children,
}: {
  engine: Engine;
  /** Only a test that seals or opens a photograph needs to supply one. */
  crypto?: PatientCrypto | undefined;
  children: ReactNode;
}) {
  return (
    <Ctx.Provider value={engine}>
      <CryptoCtx.Provider value={crypto}>{children}</CryptoCtx.Provider>
    </Ctx.Provider>
  );
}

/**
 * Undefined only where a test mounts without one. In the app it is always
 * present, so a screen reports a missing one rather than working around it.
 */
export function usePatientCrypto(): PatientCrypto | undefined {
  return useContext(CryptoCtx);
}

/** The `record` facet is the only one the UI ever sees. */
export function useRecord(): Engine["record"] {
  const e = useContext(Ctx);
  if (!e) throw new Error("useRecord must be used within EngineProvider");
  return e.record;
}

/** The `replication` facet, for `sync-context.tsx` only — the other composition root, not `ui/`. */
export function useReplication(): Engine["replication"] {
  const e = useContext(Ctx);
  if (!e) throw new Error("useReplication must be used within EngineProvider");
  return e.replication;
}

export function useProjection<T>(p: Projection<T>): T {
  const record = useRecord();
  const store = record.select(p);
  return useSyncExternalStore(store.subscribe, store.get);
}
