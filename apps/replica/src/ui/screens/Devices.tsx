import { deviceNames, recordRevocation, revokedDevices } from "@multi-class-crdt/schema-oncolight";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import type { Vault } from "../../auth/vault.js";
import { useProjection, useRecord } from "../../engine-context.js";
import { thisReplicaId } from "../../identity.js";
import { mediadorBaseUrl } from "../../mediador-url.js";
import { ScreenHeader } from "../ScreenHeader.js";

/** One row of `GET /replicas`: who holds a token, which the log cannot know. */
type Registered = {
  readonly replicaId: string;
  readonly createdAt: number;
  readonly revokedAt?: number;
};

type Listing =
  | { readonly kind: "loading" }
  | { readonly kind: "offline" }
  | { readonly kind: "ready"; readonly devices: readonly Registered[] };

function isRegistered(value: unknown): value is Registered {
  const row = value as { replicaId?: unknown; createdAt?: unknown } | null;
  return typeof row?.replicaId === "string" && typeof row.createdAt === "number";
}

function when(at: number): string {
  return new Date(at).toLocaleDateString("pt-BR");
}

export function Devices({ vault }: { vault: Vault }) {
  const record = useRecord();
  const names = useProjection(deviceNames());
  const revoked = useProjection(revokedDevices());
  const [listing, setListing] = useState<Listing>({ kind: "loading" });
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  const [reason, setReason] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const baseUrl = vault.mediadorUrl ?? mediadorBaseUrl();
  const token = vault.mediadorToken;
  const self = thisReplicaId();

  useEffect(() => {
    if (!token) {
      setListing({ kind: "offline" });
      return;
    }
    let alive = true;
    fetch(`${baseUrl}/replicas`, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (res) => {
        if (!res.ok) throw new Error(`status ${res.status}`);
        return (await res.json()) as unknown;
      })
      .then((body) => {
        if (!alive) return;
        setListing(
          Array.isArray(body) && body.every(isRegistered)
            ? { kind: "ready", devices: body }
            : { kind: "offline" },
        );
      })
      .catch(() => {
        if (alive) setListing({ kind: "offline" });
      });
    return () => {
      alive = false;
    };
  }, [baseUrl, token]);

  async function revoke(replicaId: string) {
    setWorking(true);
    setError(undefined);
    try {
      const res = await fetch(`${baseUrl}/revocations`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ replicaId }),
      });
      if (!res.ok) throw new Error(`status ${res.status}`);
      // Recorded only once the mediador has actually withdrawn access, so the log
      // never claims a revocation that did not take effect.
      await record.commit(recordRevocation(replicaId, reason));
      setListing((current) =>
        current.kind === "ready"
          ? {
              kind: "ready",
              devices: current.devices.map((d) =>
                d.replicaId === replicaId ? { ...d, revokedAt: Date.now() } : d,
              ),
            }
          : current,
      );
      setConfirming(undefined);
      setReason("");
    } catch {
      setError("Não foi possível remover o acesso agora. Tente de novo com conexão.");
    } finally {
      setWorking(false);
    }
  }

  // Offline the log still names the devices it has seen, which is enough to read
  // the list, just not to be sure it is complete.
  const rows: readonly Registered[] =
    listing.kind === "ready"
      ? listing.devices
      : [...names.keys()].map((replicaId) => ({ replicaId, createdAt: 0 }));

  return (
    <div>
      <ScreenHeader title="Aparelhos" subtitle="Quem tem acesso aos registros da equipe" />

      <div className="space-y-3 p-4">
        {listing.kind === "offline" && (
          <p className="rounded-card border border-border bg-surface-muted p-4 text-sm text-text-muted leading-5">
            Sem conexão com o mediador agora, então esta lista mostra só os aparelhos que já
            apareceram nos registros. Conecte para ver a lista completa.
          </p>
        )}

        {rows.length === 0 ? (
          <p className="rounded-card border border-border bg-surface p-4 text-sm text-text-muted">
            Nenhum aparelho além deste.
          </p>
        ) : (
          <ul className="space-y-3">
            {rows.map((device) => {
              const isSelf = device.replicaId === self;
              const gone = device.revokedAt !== undefined || revoked.has(device.replicaId);
              return (
                <li
                  key={device.replicaId}
                  className="rounded-card border border-border bg-surface p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium text-sm text-text">
                        {names.get(device.replicaId) ?? "Aparelho sem nome"}
                        {isSelf && " · este aparelho"}
                      </p>
                      {device.createdAt > 0 && (
                        <p className="pt-0.5 text-text-muted text-xs">
                          Liberado em {when(device.createdAt)}
                        </p>
                      )}
                    </div>
                    {gone && <span className="shrink-0 text-danger text-xs">Acesso removido</span>}
                  </div>

                  {gone && revoked.get(device.replicaId)?.reason && (
                    <p className="pt-2 text-sm text-text-muted leading-5">
                      {revoked.get(device.replicaId)?.reason}
                    </p>
                  )}

                  {/* Never offered for this device: that is leaving the workspace, not
                      removing someone else, and it is the one way to strand the team. */}
                  {!gone && !isSelf && confirming !== device.replicaId && (
                    <button
                      type="button"
                      onClick={() => setConfirming(device.replicaId)}
                      className="mt-3 h-11 w-full rounded-xl border border-danger-border bg-danger-soft font-medium text-danger text-sm"
                    >
                      Remover acesso
                    </button>
                  )}

                  {confirming === device.replicaId && (
                    <div className="mt-3 rounded-xl border border-danger-border bg-danger-soft p-3">
                      <p className="text-sm text-text leading-5">
                        Este aparelho deixa de enviar e de receber registros. O que já estiver
                        guardado nele é apagado na próxima vez que ele tentar sincronizar.
                      </p>
                      <label className="mt-3 block text-sm text-text-muted">
                        Motivo
                        <input
                          type="text"
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                          className="mt-1 w-full rounded-xl border border-border bg-surface px-3 py-2 text-text"
                        />
                      </label>
                      <div className="flex gap-2 pt-3">
                        <button
                          type="button"
                          onClick={() => {
                            setConfirming(undefined);
                            setReason("");
                          }}
                          className="h-11 flex-1 rounded-xl border border-border bg-surface font-medium text-sm text-text-body"
                        >
                          Cancelar
                        </button>
                        <button
                          type="button"
                          disabled={working || reason.trim() === ""}
                          onClick={() => void revoke(device.replicaId)}
                          className="h-11 flex-1 rounded-xl bg-danger font-medium text-sm text-white disabled:opacity-60"
                        >
                          Remover acesso
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {error && <p className="text-danger text-sm leading-5">{error}</p>}

        <Link to="/devices/add" className="inline-block text-brand-600 text-sm">
          Adicionar aparelho
        </Link>
      </div>
    </div>
  );
}
