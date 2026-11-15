import {
  amendSession,
  blankSessionDraft,
  draftFromSession,
  patientProfile,
  recordSession,
  retractSession,
  type SessionDetail,
  type SessionDraft,
  sessionDetail,
} from "@multi-class-crdt/schema-oncolight";
import * as Accordion from "@radix-ui/react-accordion";
import { ChevronDown, FileClock } from "lucide-react";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { draftKey } from "../../drafts/store.js";
import { useDraft } from "../../drafts/useDraft.js";
import { useProjection, useRecord } from "../../engine-context.js";
import { localIsoDay } from "../../local-day.js";
import { BackLink } from "../BackLink.js";
import { Chimes } from "./session/Chimes.js";
import { GeneralSigns } from "./session/GeneralSigns.js";
import { Header } from "./session/Header.js";
import { Hematology } from "./session/Hematology.js";
import { Lesions } from "./session/Lesions.js";
import { Oag } from "./session/Oag.js";
import { Photos } from "./session/Photos.js";
import { Protocol } from "./session/Protocol.js";

// Pre-fills today's date; the header is exempt from the filled-predicate, so this never affects what emits.
function initialDraft(): SessionDraft {
  const draft = blankSessionDraft();
  return { ...draft, header: { ...draft.header, date: localIsoDay() } };
}

// No sessionId records a new session; with one, Salvar emits amendments, never a second session.
export function SessionForm() {
  const { id: patientId = "", sessionId } = useParams();
  const patient = useProjection(patientProfile(patientId));
  // sessionDetail("") folds to undefined — the "not editing" case.
  const recorded = useProjection(sessionDetail(sessionId ?? ""));

  // Without this guard, a form mounted before recorded resolves would seed a blank draft, and Salvar would retract the whole session.
  if (sessionId !== undefined && !recorded) {
    return <p className="p-6 text-text-muted">Sessão não encontrada.</p>;
  }

  return (
    <SessionDraftForm patientId={patientId} patientName={patient?.name ?? ""} recorded={recorded} />
  );
}

/** Owns the draft. `recorded` is fixed for this component's lifetime: undefined for a new session, resolved for a correction. */
function SessionDraftForm({
  patientId,
  patientName,
  recorded,
}: {
  patientId: string;
  patientName: string;
  recorded: SessionDetail | undefined;
}) {
  const record = useRecord();
  const navigate = useNavigate();
  const [confirmingRetraction, setConfirmingRetraction] = useState(false);
  const [retractionReason, setRetractionReason] = useState("");
  const {
    value: draft,
    set: setDraft,
    discard,
    restored,
  } = useDraft<SessionDraft>(
    // Derived from the resolved session, not the route param — a second barrier against the mass-retraction hazard above.
    draftKey(patientId, recorded?.id),
    recorded ? draftFromSession(recorded) : initialDraft(),
  );

  // Salvar is the professional's explicit affirmation — nothing here runs as a side effect of typing.
  async function save() {
    await record.commit(
      recorded ? amendSession(recorded.id, recorded, draft) : recordSession(patientId, draft),
    );
    await discard();
    navigate(`/patients/${patientId}`);
  }

  // Withdraws the whole session, unlike Salvar, which corrects the instruments inside it.
  async function retract() {
    if (!recorded) return;
    await record.commit(retractSession(recorded, retractionReason));
    await discard();
    navigate(`/patients/${patientId}`);
  }

  return (
    <div>
      <header className="rounded-b-3xl bg-gradient-to-br from-brand-400 via-brand-500 to-brand-700 p-5 pt-14 text-white">
        <BackLink to={`/patients/${patientId}`} label="Voltar para o paciente" onBrand />
        <h1 className="font-display text-2xl">{recorded ? "Corrigir sessão" : "Nova sessão"}</h1>
        <p className="text-sm opacity-90">{patientName}</p>
      </header>

      <div className="space-y-3 p-4">
        {restored && (
          <div className="flex items-start gap-3 rounded-card border border-border-subtle bg-brand-50 p-4">
            <FileClock className="h-5 w-5 shrink-0 text-brand-700" aria-hidden />
            <div className="min-w-0 flex-1 text-sm leading-6">
              <p className="font-medium text-text">Rascunho recuperado</p>
              <p className="pt-1 text-text-muted">
                Você começou esta sessão antes e não salvou. Continue de onde parou, ou descarte
                para recomeçar do zero.
              </p>
              <button
                type="button"
                onClick={() => void discard()}
                className="mt-2 font-medium text-brand-700 text-sm"
              >
                Descartar rascunho
              </button>
            </div>
          </div>
        )}

        <Accordion.Root type="multiple" defaultValue={["header"]} className="space-y-3">
          <Accordion.Item value="header" className="rounded-card border border-border bg-surface">
            <Accordion.Header>
              <Accordion.Trigger
                type="button"
                className="flex w-full items-center justify-between p-4 text-left text-sm font-medium text-text"
              >
                Dados da sessão
                <ChevronDown className="h-4 w-4" aria-hidden />
              </Accordion.Trigger>
            </Accordion.Header>
            <Accordion.Content className="px-4 pb-4">
              <Header value={draft.header} onChange={(header) => setDraft({ ...draft, header })} />
            </Accordion.Content>
          </Accordion.Item>

          <Accordion.Item value="lesions" className="rounded-card border border-border bg-surface">
            <Accordion.Header>
              <Accordion.Trigger
                type="button"
                className="flex w-full items-center justify-between p-4 text-left text-sm font-medium text-text"
              >
                Descrição das lesões
                <ChevronDown className="h-4 w-4" aria-hidden />
              </Accordion.Trigger>
            </Accordion.Header>
            <Accordion.Content className="px-4 pb-4">
              <Lesions
                value={draft.lesions}
                onChange={(lesions) => setDraft({ ...draft, lesions })}
              />
            </Accordion.Content>
          </Accordion.Item>

          <Accordion.Item value="oag" className="rounded-card border border-border bg-surface">
            <Accordion.Header>
              <Accordion.Trigger
                type="button"
                className="flex w-full items-center justify-between p-4 text-left text-sm font-medium text-text"
              >
                Guia de Avaliação Oral (OAG)
                <ChevronDown className="h-4 w-4" aria-hidden />
              </Accordion.Trigger>
            </Accordion.Header>
            <Accordion.Content className="px-4 pb-4">
              <Oag value={draft.oag} onChange={(oag) => setDraft({ ...draft, oag })} />
            </Accordion.Content>
          </Accordion.Item>

          <Accordion.Item value="chimes" className="rounded-card border border-border bg-surface">
            <Accordion.Header>
              <Accordion.Trigger
                type="button"
                className="flex w-full items-center justify-between p-4 text-left text-sm font-medium text-text"
              >
                Escala de dor ChIMES
                <ChevronDown className="h-4 w-4" aria-hidden />
              </Accordion.Trigger>
            </Accordion.Header>
            <Accordion.Content className="px-4 pb-4">
              <Chimes value={draft.chimes} onChange={(chimes) => setDraft({ ...draft, chimes })} />
            </Accordion.Content>
          </Accordion.Item>

          <Accordion.Item
            value="generalSigns"
            className="rounded-card border border-border bg-surface"
          >
            <Accordion.Header>
              <Accordion.Trigger
                type="button"
                className="flex w-full items-center justify-between p-4 text-left text-sm font-medium text-text"
              >
                Sinais gerais
                <ChevronDown className="h-4 w-4" aria-hidden />
              </Accordion.Trigger>
            </Accordion.Header>
            <Accordion.Content className="px-4 pb-4">
              <GeneralSigns
                value={draft.generalSigns}
                onChange={(generalSigns) => setDraft({ ...draft, generalSigns })}
              />
            </Accordion.Content>
          </Accordion.Item>

          <Accordion.Item value="protocol" className="rounded-card border border-border bg-surface">
            <Accordion.Header>
              <Accordion.Trigger
                type="button"
                className="flex w-full items-center justify-between p-4 text-left text-sm font-medium text-text"
              >
                Protocolo do laser
                <ChevronDown className="h-4 w-4" aria-hidden />
              </Accordion.Trigger>
            </Accordion.Header>
            <Accordion.Content className="px-4 pb-4">
              <Protocol
                value={draft.applications}
                onChange={(applications) => setDraft({ ...draft, applications })}
              />
            </Accordion.Content>
          </Accordion.Item>

          <Accordion.Item
            value="hematology"
            className="rounded-card border border-border bg-surface"
          >
            <Accordion.Header>
              <Accordion.Trigger
                type="button"
                className="flex w-full items-center justify-between p-4 text-left text-sm font-medium text-text"
              >
                Hematologia
                <ChevronDown className="h-4 w-4" aria-hidden />
              </Accordion.Trigger>
            </Accordion.Header>
            <Accordion.Content className="px-4 pb-4">
              <Hematology
                value={draft.hematology}
                onChange={(hematology) => setDraft({ ...draft, hematology })}
              />
            </Accordion.Content>
          </Accordion.Item>

          <Accordion.Item value="photos" className="rounded-card border border-border bg-surface">
            <Accordion.Header>
              <Accordion.Trigger
                type="button"
                className="flex w-full items-center justify-between p-4 text-left text-sm font-medium text-text"
              >
                Fotos
                <ChevronDown className="h-4 w-4" aria-hidden />
              </Accordion.Trigger>
            </Accordion.Header>
            <Accordion.Content className="px-4 pb-4">
              <Photos
                patientId={patientId}
                value={draft.photos}
                onChange={(photos) => setDraft({ ...draft, photos })}
              />
            </Accordion.Content>
          </Accordion.Item>
        </Accordion.Root>

        <button
          type="button"
          onClick={save}
          className="h-12 w-full rounded-xl bg-brand-500 font-medium text-white"
        >
          Salvar
        </button>

        {recorded !== undefined && (
          <div className="rounded-card border border-border bg-surface p-4">
            {confirmingRetraction ? (
              <div className="rounded-xl border border-danger-border bg-danger-soft p-3">
                <p className="mb-3 text-sm">
                  A sessão inteira sai da lista do paciente, com as avaliações, aplicações, exames e
                  fotos registrados nela. Ela continua no histórico, marcada como removida e com o
                  motivo.
                </p>
                <label htmlFor="retraction-reason" className="mb-1 block text-sm text-text-muted">
                  Motivo da remoção
                </label>
                <textarea
                  id="retraction-reason"
                  value={retractionReason}
                  onChange={(e) => setRetractionReason(e.target.value)}
                  className="mb-3 h-20 w-full rounded-xl border border-border p-2 text-sm"
                />
                <Action
                  label="Confirmar remoção"
                  destructive
                  disabled={retractionReason.trim() === ""}
                  onClick={retract}
                />
              </div>
            ) : (
              <Action label="Remover esta sessão" onClick={() => setConfirmingRetraction(true)} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Action({
  label,
  onClick,
  disabled = false,
  destructive = false,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  destructive?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`h-11 w-full rounded-xl text-sm disabled:opacity-50 ${
        destructive ? "bg-danger font-medium text-white" : "border border-border"
      }`}
    >
      {label}
    </button>
  );
}
