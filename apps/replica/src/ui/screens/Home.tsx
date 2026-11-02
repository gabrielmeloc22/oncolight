import { patientList, recentSessions } from "@multi-class-crdt/schema-oncolight";
import { ChevronRight, RefreshCw } from "lucide-react";
import { Link } from "react-router";
import { useProjection } from "../../engine-context.js";
import { localIsoDay as isoDay } from "../../local-day.js";
import { isActionableDivergence, useSyncState } from "../../sync-context.js";
import { Logo } from "../Logo.js";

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
      <header className="rounded-b-[24px] bg-gradient-to-br from-brand-500 to-brand-700 px-6 pt-14 pb-8 text-white">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Logo className="h-[26px] w-[26px]" />
            <span className="font-display font-medium text-base leading-6 tracking-[-0.16px]">
              OncoLight
            </span>
          </div>
          {/* Glanced at, not a fifth tab — stays visible even when not registered. */}
          <Link
            to="/sync"
            aria-label={syncLinkLabel(pendingToPublish, divergenceCount)}
            className="relative flex h-9 w-9 items-center justify-center rounded-full bg-white/15 text-white"
          >
            <RefreshCw className="h-4 w-4" aria-hidden />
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
        <p className="pt-5 text-sm leading-5 opacity-80">Olá,</p>
        <h1 className="font-display font-medium text-xl leading-7">{actorName}</h1>

        <div className="mt-5 grid grid-cols-2 gap-3">
          <div className="rounded-2xl bg-white/15 p-3 backdrop-blur-[8px]">
            <p className="text-xs leading-4 opacity-80">Em tratamento</p>
            <p className="pt-1 text-2xl leading-8">{inTreatment}</p>
          </div>
          <div className="rounded-2xl bg-white/15 p-3 backdrop-blur-[8px]">
            <p className="text-xs leading-4 opacity-80">Sessões esta semana</p>
            <p className="pt-1 text-2xl leading-8">{thisWeek}</p>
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

      <section className="px-5 py-6">
        <div className="flex items-center justify-between px-1">
          <h2 className="font-display font-medium text-sm text-text-muted leading-5">
            Sessões recentes
          </h2>
          <Link
            to="/patients"
            className="flex items-center font-medium text-brand-700 text-xs leading-4"
          >
            Ver todos
            <ChevronRight className="ml-0.5 h-3 w-3" aria-hidden />
          </Link>
        </div>

        {sessions.length === 0 ? (
          <p className="mt-3 rounded-2xl border border-border-subtle bg-surface p-4 text-sm text-text-muted">
            Nenhuma sessão registrada ainda.
          </p>
        ) : (
          <ul className="mt-3 overflow-hidden rounded-2xl border border-border-subtle bg-surface">
            {sessions.slice(0, 5).map((s, i, shown) => (
              <li key={s.id}>
                <Link
                  to={`/patients/${s.patientId}`}
                  className={`flex items-center gap-3 p-4 ${
                    i === shown.length - 1 ? "" : "border-border-subtle border-b"
                  }`}
                >
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-150 font-medium text-base text-brand-700 leading-6">
                    {s.patientName.trim().charAt(0).toUpperCase() || "?"}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-sm text-text leading-5">
                      {s.patientName || "Sem nome"}
                    </span>
                    <span className="block truncate font-medium text-text-muted text-xs leading-4">
                      {s.diagnosis}
                    </span>
                  </span>
                  <span
                    className={`shrink-0 rounded-full px-2 py-1 font-medium text-xs leading-4 ${
                      s.date === today
                        ? "bg-brand-50 text-brand-700"
                        : "bg-border-subtle text-text-muted"
                    }`}
                  >
                    {relativeDay(s.date, today, yesterday)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
