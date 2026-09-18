import { patientList, recentSessions } from "@multi-class-crdt/schema-oncolight";
import { RefreshCw, Sparkles } from "lucide-react";
import { Link } from "react-router";
import { useProjection } from "../../engine-context.js";
import { isActionableDivergence, useSyncState } from "../../sync-context.js";
import { Logo } from "../Logo.js";

/** ISO day, in the device's own timezone rather than UTC. */
function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function relativeDay(date: string, today: string, yesterday: string): string {
  if (date === today) return "Hoje";
  if (date === yesterday) return "Ontem";
  const [y, m, d] = date.split("-");
  return y && m && d ? `${d}/${m}` : date;
}

// Both badges' counts belong in the accessible name too; divergences are named first since they need a human more urgently.
function syncLinkLabel(pendingToPublish: number, divergenceCount: number): string {
  const parts: string[] = [];
  if (divergenceCount > 0) {
    parts.push(
      divergenceCount === 1
        ? "1 divergência aguardando revisão"
        : `${divergenceCount} divergências aguardando revisão`,
    );
  }
  if (pendingToPublish > 0) {
    parts.push(
      pendingToPublish === 1
        ? "1 operação aguardando envio"
        : `${pendingToPublish} operações aguardando envio`,
    );
  }
  if (parts.length === 0) return "Sincronização";
  return `Sincronização, ${parts.join(", ")}`;
}

export function Home({ actorName }: { actorName: string }) {
  const patients = useProjection(patientList);
  const sessions = useProjection(recentSessions);
  // pendingToPublish is a live local fact regardless of registration status.
  const syncState = useSyncState();
  const { pendingToPublish } = syncState;
  // Divergences only exist once a pull has run — "not-registered" carries a real zero.
  const divergenceCount =
    syncState.status === "ready" ? syncState.divergences.filter(isActionableDivergence).length : 0;
  const inTreatment = patients.filter((p) => p.status === "in_treatment").length;
  // Counted apart from Em tratamento — this replica can't read their situation, so counting them as treated would be unrecorded fact.
  const unresolved = patients.filter((p) => p.status === "unresolved").length;

  // "This week" is computed here, not in recentSessions, so the projection stays a pure fold.
  const now = new Date();
  const today = isoDay(now);
  const yesterday = isoDay(new Date(now.getTime() - 86_400_000));
  const weekStart = isoDay(new Date(now.getTime() - 6 * 86_400_000));
  const thisWeek = sessions.filter((s) => s.date >= weekStart && s.date <= today).length;

  return (
    <div>
      <header className="rounded-b-3xl bg-gradient-to-br from-brand-400 via-brand-500 to-brand-700 p-6 pt-14 text-white">
        <div className="mb-6 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Logo className="h-7 w-7" />
            <span className="font-display text-lg">OncoLight</span>
          </div>
          {/* Glanced at, not a fifth tab — stays visible even when not registered. */}
          <Link
            to="/sync"
            aria-label={syncLinkLabel(pendingToPublish, divergenceCount)}
            className="relative flex h-9 w-9 items-center justify-center rounded-full bg-white/15 text-white"
          >
            <RefreshCw className="h-5 w-5" aria-hidden />
            {pendingToPublish > 0 && (
              <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full border border-white/40 bg-white/15 px-1 text-[10px] font-medium text-white">
                {pendingToPublish}
              </span>
            )}
            {/* Distinct position/colour from the backlog badge — must never be mistaken for one count. */}
            {divergenceCount > 0 && (
              <span className="absolute -bottom-1 -left-1 flex h-5 min-w-5 items-center justify-center rounded-full border border-white/40 bg-status-deceased px-1 text-[10px] font-medium text-white">
                {divergenceCount}
              </span>
            )}
          </Link>
        </div>
        <p className="text-sm opacity-90">Olá,</p>
        <h1 className="font-display text-2xl">{actorName}</h1>

        <div className="mt-5 grid grid-cols-2 gap-3">
          <div className="rounded-card bg-white/15 p-4">
            <p className="text-sm opacity-90">Em tratamento</p>
            <p className="text-3xl">{inTreatment}</p>
          </div>
          <div className="rounded-card bg-white/15 p-4">
            <p className="text-sm opacity-90">Sessões esta semana</p>
            <p className="text-3xl">{thisWeek}</p>
          </div>
        </div>

        {unresolved > 0 && (
          <p className="mt-3 text-xs opacity-90">
            {unresolved === 1
              ? "1 paciente com situação não reconhecida"
              : `${unresolved} pacientes com situação não reconhecida`}
          </p>
        )}
      </header>

      <div className="space-y-5 p-4">
        <section className="rounded-card border border-border bg-surface p-4">
          <div className="flex gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-500">
              <Sparkles className="h-5 w-5" aria-hidden />
            </div>
            <div>
              <h2 className="text-sm font-medium text-text">Sobre o OncoLight</h2>
              <p className="mt-1 text-sm text-text-muted">
                Ferramenta clínica para acompanhar a fotobiomodulação (laserterapia) no manejo da
                mucosite oral em pacientes pediátricos oncológicos. Registre pacientes, sessões e
                evolução, e acesse conteúdos de educação em saúde.
              </p>
            </div>
          </div>
        </section>

        <section>
          <div className="mb-2 flex items-baseline justify-between">
            <h2 className="text-sm text-text-muted">Sessões recentes</h2>
            <Link to="/patients" className="text-sm text-brand-500">
              Ver pacientes ›
            </Link>
          </div>

          {sessions.length === 0 ? (
            <p className="rounded-card border border-border bg-surface p-4 text-sm text-text-muted">
              Nenhuma sessão registrada ainda.
            </p>
          ) : (
            <ul className="space-y-2">
              {sessions.slice(0, 5).map((s) => (
                <li key={s.id}>
                  <Link
                    to={`/patients/${s.patientId}`}
                    className="flex items-center gap-3 rounded-card border border-border bg-surface p-3"
                  >
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-50 font-medium text-brand-700">
                      {s.patientName.trim().charAt(0).toUpperCase() || "?"}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-text">
                        {s.patientName || "Sem nome"}
                      </span>
                    </span>
                    <span className="shrink-0 rounded-full bg-brand-50 px-3 py-1 text-xs text-brand-700">
                      {relativeDay(s.date, today, yesterday)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
