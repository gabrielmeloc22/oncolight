import { newOpId, type ReplicaId } from "@multi-class-crdt/engine";

const ID_KEY = "oncolight.replica.id";
const NAME_KEY = "oncolight.replica.nome";

// Not the actor — the same nurse on two devices is two replicas and one author. Generated once, opaque, never derived from the user.
export function thisReplicaId(): ReplicaId {
  const stored = localStorage.getItem(ID_KEY);
  if (stored) return stored as ReplicaId;
  const generated = newOpId() as string as ReplicaId;
  localStorage.setItem(ID_KEY, generated);
  return generated;
}

export function replicaName(): string {
  return localStorage.getItem(NAME_KEY) ?? "Este aparelho";
}

export function renameReplica(name: string): void {
  localStorage.setItem(NAME_KEY, name);
}
