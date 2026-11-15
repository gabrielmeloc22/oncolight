import type { OpId } from "@multi-class-crdt/engine";
import {
  type AssessmentPayload,
  CHIMES_FACES,
  CHIMES_QUESTIONS,
  GENERAL_SIGNS,
  HEMATOLOGY_ANALYTES,
  MUCOSITIS_GRADES,
  OAG_CATEGORIES,
  type SessionDetail,
  UNANSWERED,
} from "@multi-class-crdt/schema-oncolight";
import { ChevronDown } from "lucide-react";
import {
  ACCEPTABILITY_LABELS,
  INDICATION_LABELS,
  sessionFieldLabel,
} from "./session/session-fields.js";

export type RecordedItem = {
  readonly opId: OpId;
  readonly title: string;
  readonly fields: readonly (readonly [string, string])[];
};

export type RecordedGroup = {
  readonly heading: string;
  readonly items: readonly RecordedItem[];
};

const INSTRUMENT_LABEL: Record<string, string> = {
  lesoes: "Descrição das lesões",
  oag: "Guia de Avaliação Oral",
  chimes: "Escala de dor ChIMES",
  sinais_gerais: "Sinais gerais",
};

const SIGN_STATE_LABEL: Record<string, string> = { normal: "Normal", alterado: "Alterado" };
const ADULT_SEES_LABEL: Record<string, string> = {
  sim: "Sim",
  nao: "Não",
  nao_sei: "Não sei",
};

const TECHNIQUE_LABEL: Record<string, string> = {
  continuo: "Contínuo",
  varredura: "Varredura",
};

const LASER_LABEL: Record<string, string> = {
  vermelho_660: "Vermelho (660 nm)",
  infravermelho_808: "Infravermelho (808 nm)",
  apdt: "aPDT",
};

function show(value: unknown, labels?: Record<string, string>): string | undefined {
  if (value === UNANSWERED || value === undefined || value === null || value === "")
    return undefined;
  const raw = String(value);
  return labels?.[raw] ?? raw;
}

/** Dates are stored ISO; the record and the printed document both read dd/mm/yyyy. */
function showDate(value: unknown): string | undefined {
  const iso = show(value);
  if (iso === undefined) return undefined;
  const [y, m, d] = iso.split("-");
  return y && m && d ? `${d}/${m}/${y}` : iso;
}

function pairs(
  entries: readonly (readonly [string, string | undefined])[],
): readonly (readonly [string, string])[] {
  return entries.filter((e): e is readonly [string, string] => e[1] !== undefined);
}

/**
 * Each instrument records a different shape, so each is read on its own terms.
 * A generic walk over the payload prints nested records as "[object Object]".
 */
function assessmentFields(payload: AssessmentPayload): readonly (readonly [string, string])[] {
  switch (payload.instrument) {
    case "lesoes":
      return pairs([
        [
          "Lesões fundamentais",
          payload.fundamental.length > 0 ? payload.fundamental.join(", ") : undefined,
        ],
        ["Outro", show(payload.other)],
        [
          "Grau de mucosite",
          payload.mucositisGrade === UNANSWERED
            ? undefined
            : (MUCOSITIS_GRADES.find((g) => g.grade === payload.mucositisGrade)?.label ??
              String(payload.mucositisGrade)),
        ],
        ["Descrição", show(payload.description)],
      ]);

    case "oag":
      return pairs([
        ...OAG_CATEGORIES.map((category) => {
          const score = payload.scores[category.key];
          return [
            category.label,
            score === UNANSWERED || score === undefined
              ? undefined
              : (category.scores[score - 1] ?? String(score)),
          ] as const;
        }),
        ["Observações", show(payload.notes)],
      ]);

    case "chimes":
      return pairs([
        ...CHIMES_QUESTIONS.map((question) => {
          const answer = payload.answers[question.key];
          return [
            question.label,
            answer === UNANSWERED || answer === undefined
              ? undefined
              : (CHIMES_FACES.find((f) => f.value === answer)?.label ?? String(answer)),
          ] as const;
        }),
        ["Tomou remédio", yesNo(payload.tookMedication)],
        ["Remédio para dor na boca", yesNo(payload.medicationForMouthPain)],
        ["Um adulto viu feridas", show(payload.adultSeesSore, ADULT_SEES_LABEL)],
      ]);

    case "sinais_gerais":
      return pairs(
        GENERAL_SIGNS.flatMap((sign) => {
          const entry = payload.signs[sign.key];
          return [
            [sign.label, show(entry?.state, SIGN_STATE_LABEL)] as const,
            [`${sign.label} — observações`, show(entry?.notes)] as const,
          ];
        }),
      );
  }
}

function yesNo(value: boolean | null): string | undefined {
  if (value === UNANSWERED || value === undefined) return undefined;
  return value ? "Sim" : "Não";
}

/** The session's own content, grouped so a screen never prints one label twice. */
export function groupSessionRecord(session: SessionDetail): readonly RecordedGroup[] {
  const groups: RecordedGroup[] = [];

  const header = session.header.payload as Record<string, unknown>;
  groups.push({
    heading: "Sessão",
    items: [
      {
        opId: session.header.opId,
        title: "Sessão",
        // Every field the header form records: a record that drops the complaint
        // or the acceptability is not the session the nurse wrote down.
        fields: pairs([
          [sessionFieldLabel("date"), showDate(header.date)],
          [sessionFieldLabel("practitioner"), show(header.practitioner)],
          [sessionFieldLabel("complaint"), show(header.complaint)],
          [sessionFieldLabel("indication"), show(header.indication, INDICATION_LABELS)],
          [sessionFieldLabel("acceptability"), show(header.acceptability, ACCEPTABILITY_LABELS)],
          [sessionFieldLabel("oralHygiene"), show(header.oralHygiene)],
          [sessionFieldLabel("notes"), show(header.notes)],
        ]),
      },
    ],
  });

  if (session.assessments.length > 0) {
    groups.push({
      heading: `Avaliações (${session.assessments.length})`,
      items: session.assessments.map((a) => ({
        opId: a.opId,
        title: INSTRUMENT_LABEL[a.payload.instrument] ?? a.payload.instrument,
        fields: assessmentFields(a.payload),
      })),
    });
  }

  if (session.applications.length > 0) {
    groups.push({
      heading: `Aplicações de laser (${session.applications.length})`,
      items: session.applications.map((a) => ({
        opId: a.opId,
        title: a.payload.site,
        fields: pairs([
          ["Número de pontos", show(a.payload.points)],
          ["Dose (J)", show(a.payload.doseJoules)],
          ["Técnica", show(a.payload.technique, TECHNIQUE_LABEL)],
          ["Tipo de aplicação", show(a.payload.laser, LASER_LABEL)],
          ["Lesão alvo", show(a.payload.targetLesion)],
          ["Observações", show(a.payload.notes)],
        ]),
      })),
    });
  }

  if (session.exam) {
    const exam = session.exam.payload;
    groups.push({
      heading: "Exame hematológico",
      items: [
        {
          opId: session.exam.opId,
          title: "Exame hematológico",
          fields: pairs([
            ["Data da coleta (basal)", showDate(exam.baselineDate)],
            ["Data da coleta (pós-QT)", showDate(exam.postChemoDate)],
            // Written as the nurse typed them, which is why a blank one is simply absent.
            ...HEMATOLOGY_ANALYTES.flatMap((analyte) => {
              const cell = exam.values[analyte.key];
              return [
                [`${analyte.label} — basal`, show(cell?.baseline)] as const,
                [`${analyte.label} — pós-QT`, show(cell?.postChemo)] as const,
              ];
            }),
          ]),
        },
      ],
    });
  }

  if (session.photos.length > 0) {
    groups.push({
      heading: `Fotos (${session.photos.length})`,
      items: session.photos.map((p) => ({
        opId: p.opId,
        title: String(p.payload.moment),
        fields: pairs([
          ["Capturada em", show(new Date(p.payload.capturedAt).toLocaleString("pt-BR"))],
        ]),
      })),
    });
  }

  return groups;
}

export function SessionRecordList({
  groups,
  retracted,
}: {
  groups: readonly RecordedGroup[];
  retracted: ReadonlySet<string>;
}) {
  return (
    <div className="space-y-6">
      {groups.map((group) => (
        <div key={group.heading}>
          <h3 className="border-border-subtle border-b pb-1 font-semibold text-[11px] text-text-faint uppercase tracking-wider">
            {group.heading}
          </h3>
          {group.items.length === 1 && group.items[0] ? (
            <SingleItem item={group.items[0]} retracted={retracted.has(group.items[0].opId)} />
          ) : (
            <ul className="divide-y divide-border-subtle">
              {group.items.map((item) => (
                <li key={item.opId}>
                  <details className="py-2.5">
                    <summary
                      className={`flex cursor-pointer items-center justify-between gap-2 text-sm ${
                        retracted.has(item.opId) ? "text-text-muted line-through" : "text-text"
                      }`}
                    >
                      <span className="min-w-0 truncate font-medium">{item.title}</span>
                      <ChevronDown className="h-4 w-4 shrink-0 text-text-muted" aria-hidden />
                    </summary>
                    <Fields item={item} />
                  </details>
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}

/** A group holding one item needs no row to open: its fields are the content. */
function SingleItem({ item, retracted }: { item: RecordedItem; retracted: boolean }) {
  return (
    <div className={retracted ? "opacity-60" : ""}>
      {retracted && <p className="pt-2 text-danger text-xs">Removido</p>}
      <Fields item={item} />
    </div>
  );
}

function Fields({ item }: { item: RecordedItem }) {
  if (item.fields.length === 0) {
    return <p className="pt-3 text-sm text-text-muted">Nada preenchido.</p>;
  }
  return (
    <dl className="space-y-3 pt-3">
      {item.fields.map(([label, value]) => (
        <div key={label}>
          <dt className="text-text-muted text-xs">{label}</dt>
          <dd className="pt-0.5 text-sm text-text leading-6">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
