import { Link } from "react-router";
import { isActionableDivergence, type SyncState, useSyncState } from "../../sync-context.js";

// pt-BR text below is diacritic-sensitive; tests pin it verbatim.

// Local records are stranded permanently until an infra operator reopens signup on the mediador.
const NOT_REGISTERED =
  "Este aparelho ainda não está registrado no mediador. Os registros feitos aqui continuam " +
  "guardados neste aparelho e não são enviados a nenhum outro lugar até que o registro seja " +
  "concluído. Se este era o único aparelho registrado, peça a quem administra a infraestrutura " +
  "do OncoLight para reabrir o cadastro no mediador, e registre este aparelho novamente.";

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
    <div className="p-4">
      <header className="mb-4">
        <h1 className="font-display text-2xl">Sincronização</h1>
      </header>

      {state.status === "not-registered" ? (
        <>
          <div className="mb-4 rounded-card border border-dashed border-border bg-surface p-4">
            <p className="text-sm text-text-muted">{NOT_REGISTERED}</p>
          </div>
          <section className="rounded-card border border-border bg-surface p-4">
            <h2 className="mb-1 text-sm text-text-muted">Aguardando envio</h2>
            <p className="text-sm text-text">{pendingLabel(state.pendingToPublish)}</p>
          </section>
        </>
      ) : (
        <Ready state={state} />
      )}
    </div>
  );
}

function Ready({ state }: { readonly state: Extract<SyncState, { status: "ready" }> }) {
  const { pendingToPublish, divergences, gaps, unreadable, syncing, lastError, syncNow } = state;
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
        <p role="alert" className="mb-4 text-sm text-status-deceased">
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
          <h2 className="mb-1 text-sm text-text-muted">Operações ilegíveis</h2>
          <p className="text-sm text-text">{unreadableLabel(unreadable)}</p>
        </section>

        <section className="rounded-card border border-border bg-surface p-4">
          <h2 className="mb-1 text-sm text-text-muted">Aparelhos</h2>
          <p className="text-sm text-text">
            Admita outro aparelho mostrando um código e dizendo uma frase em voz alta.
          </p>
          <Link to="/devices/add" className="mt-2 inline-block text-sm text-brand-600">
            Adicionar aparelho
          </Link>
        </section>
      </div>
    </>
  );
}
