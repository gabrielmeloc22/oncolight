import { Info } from "lucide-react";
import { Link } from "react-router";
import { isActionableDivergence, type SyncState, useSyncState } from "../../sync-context.js";
import { ScreenHeader } from "../ScreenHeader.js";

// pt-BR text below is diacritic-sensitive; tests pin it verbatim.

const NOT_REGISTERED =
  "Este aparelho ainda não envia registros. O que você anotar fica guardado aqui até o acesso " +
  "ser liberado.";

/** `gaps` is `null` until a pull has ever completed, kept distinct from `{}` (checked, nothing missing). */
const GAPS_UNKNOWN = "Não foi possível verificar o que falta receber nesta tentativa.";

function pendingLabel(count: number): string {
  if (count === 0) return "Nada aguardando envio.";
  return count === 1 ? "1 operação aguardando envio." : `${count} operações aguardando envio.`;
}

function gapLabel(count: number): string {
  return count === 1
    ? "1 operação conhecida, ainda não recebida."
    : `${count} operações conhecidas, ainda não recebidas.`;
}

function divergenceLabel(count: number): string {
  if (count === 0) return "Nenhuma divergência aguardando revisão.";
  return count === 1
    ? "1 divergência aguardando revisão humana."
    : `${count} divergências aguardando revisão humana.`;
}

/** `photos` is null until a cycle has run in this session, kept distinct from a
 *  cycle that ran and found everything already here. */
function photoLabel(photos: Extract<SyncState, { status: "ready" }>["photos"]): string {
  if (photos === null) return "Ainda não verificado nesta sessão.";
  if (photos.waiting === 0)
    return "Todas as fotos registradas estão guardadas no mediador. Cada uma é baixada quando você abre a sessão.";
  return photos.waiting === 1
    ? "1 foto ainda não chegou do aparelho que a registrou."
    : `${photos.waiting} fotos ainda não chegaram dos aparelhos que as registraram.`;
}

/** Rows this device pulled but couldn't open, counted for as long as this screen
 *  lives. The count is not stored, so a reload clears it while the rows stay gone. */
function unreadableLabel(count: number): string {
  if (count === 0) return "Nenhuma operação recebida ficou ilegível.";
  return count === 1
    ? "1 operação recebida não pôde ser lida."
    : `${count} operações recebidas não puderam ser lidas.`;
}

// divergences means concurrent writes needing human review, never the engine's ordinary edit history.
// The manual button exists because online reflects interface state, not reachability.
export function SyncStatus() {
  const state = useSyncState();

  return (
    <div>
      <ScreenHeader title="Sincronização" />

      <div className="p-4">
        {state.status === "not-registered" ? (
          <div className="space-y-3">
            <div className="flex gap-3 rounded-2xl border border-border-subtle bg-brand-50 p-4">
              <Info className="h-5 w-5 shrink-0 text-brand-700" aria-hidden />
              <p className="min-w-0 text-sm text-text-body leading-6">{NOT_REGISTERED}</p>
            </div>

            <Link
              to="/recuperar"
              className="flex h-12 items-center justify-center rounded-[14px] bg-brand-500 font-medium text-sm text-white leading-5"
            >
              Registrar este aparelho
            </Link>

            <section className="rounded-2xl border border-border-subtle bg-surface p-4">
              <h2 className="mb-1 text-sm text-text-muted">Aguardando envio</h2>
              <p className="text-sm text-text">{pendingLabel(state.pendingToPublish)}</p>
            </section>
          </div>
        ) : (
          <Ready state={state} />
        )}
      </div>
    </div>
  );
}

function Ready({ state }: { readonly state: Extract<SyncState, { status: "ready" }> }) {
  const { pendingToPublish, divergences, gaps, unreadable, syncing, lastError, photos, syncNow } =
    state;
  const gapsEntries = Object.entries(gaps ?? {}).filter(([, count]) => count > 0);
  const actionableDivergences = divergences.filter(isActionableDivergence);

  return (
    <>
      <button
        type="button"
        onClick={() => void syncNow()}
        disabled={syncing}
        className="mb-4 h-12 w-full rounded-xl bg-brand-500 font-medium text-white disabled:opacity-60"
      >
        {syncing ? "Sincronizando..." : "Sincronizar agora"}
      </button>

      {/* Already a complete pt-BR sentence — renders on its own, no extra framing. */}
      {lastError && (
        <p role="alert" className="mb-4 text-sm text-danger">
          {lastError}
        </p>
      )}

      <div className="space-y-3">
        <section className="rounded-card border border-border bg-surface p-4">
          <h2 className="mb-1 text-sm text-text-muted">Aguardando envio</h2>
          <p className="text-sm text-text">{pendingLabel(pendingToPublish)}</p>
        </section>

        <section className="rounded-card border border-border bg-surface p-4">
          <h2 className="mb-1 text-sm text-text-muted">Aguardando recebimento</h2>
          {gaps === null ? (
            <p className="text-sm text-text-muted">{GAPS_UNKNOWN}</p>
          ) : gapsEntries.length === 0 ? (
            <p className="text-sm text-text">Nada pendente de outros aparelhos.</p>
          ) : (
            <ul className="space-y-1 text-sm text-text">
              {gapsEntries.map(([replica, count]) => (
                <li key={replica}>
                  Aparelho {replica}: {gapLabel(count)}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-card border border-border bg-surface p-4">
          <h2 className="mb-1 text-sm text-text-muted">Divergências</h2>
          <p className="text-sm text-text">{divergenceLabel(actionableDivergences.length)}</p>
          <Link to="/sync/divergences" className="mt-2 inline-block text-sm text-brand-600">
            Revisar divergências
          </Link>
        </section>

        <section className="rounded-card border border-border bg-surface p-4">
          <h2 className="mb-1 text-sm text-text-muted">Fotos</h2>
          <p className="text-sm text-text">{photoLabel(photos)}</p>
        </section>

        <section className="rounded-card border border-border bg-surface p-4">
          <h2 className="mb-1 text-sm text-text-muted">Operações ilegíveis</h2>
          <p className="text-sm text-text">{unreadableLabel(unreadable)}</p>
        </section>

        <section className="rounded-card border border-border bg-surface p-4">
          <h2 className="mb-1 text-sm text-text-muted">Aparelhos</h2>
          <p className="text-sm text-text">
            Admita outro aparelho mostrando um código para a câmera dele, pessoalmente.
          </p>
          <div className="mt-2 flex gap-4">
            <Link to="/devices" className="text-sm text-brand-600">
              Ver aparelhos
            </Link>
            <Link to="/devices/add" className="text-sm text-brand-600">
              Adicionar aparelho
            </Link>
          </div>
        </section>
      </div>
    </>
  );
}
