import {
  type AuditEntry,
  actorNames,
  deviceNames,
  patientAudit,
  patientProfile,
} from "@multi-class-crdt/schema-oncolight";
import { Link, useParams } from "react-router";
import { useProjection } from "../../engine-context.js";
import { BackLink } from "../BackLink.js";
import { patientFieldLabel, patientFieldOrder } from "../patient-fields.js";

export type AuditNode = AuditEntry & {
  children: AuditNode[];
  alsoFields?: readonly string[];
  /** Set on a row standing for a whole session: how many operations it covers. */
  grouped?: number;
};

/**
 * One commit writes a registration field per operation, so filling a form in
 * produces a run of entries that a person reads as one act. They are folded here
 * and not in the projection: the trail has to keep every operation reachable by
 * its own id, which a collapsed entry would lose. Anything retracted, amended, or
 * carrying amendments of its own stays on its own line, because those are the
 * entries this screen exists to show.
 */
function foldCommits(nodes: readonly AuditNode[]): AuditNode[] {
  const out: AuditNode[] = [];
  for (const node of nodes) {
    const open = out[out.length - 1];
    const foldable = node.field !== undefined && !node.retracted && node.children.length === 0;
    const continues =
      foldable &&
      open !== undefined &&
      open.field !== undefined &&
      !open.retracted &&
      open.children.length === 0 &&
      open.at === node.at &&
      open.actor === node.actor &&
      open.replica === node.replica &&
      open.kind === node.kind;
    if (continues && open) {
      out[out.length - 1] = { ...open, alsoFields: [...(open.alsoFields ?? []), node.field] };
      continue;
    }
    out.push(node);
  }
  return out;
}

/**
 * One session is one act, so its operations collapse into a single row anchored
 * on the session's own entry. Each operation stays reachable from the detail
 * screen, which is where a retraction has to name them individually.
 */
export function foldSessions(nodes: readonly AuditNode[]): AuditNode[] {
  const out: AuditNode[] = [];
  const anchorFor = new Map<string, number>();

  for (const node of nodes) {
    const session = node.sessionId;
    if (session === undefined || node.amends !== undefined) {
      out.push(node);
      continue;
    }
    const at = anchorFor.get(session);
    if (at === undefined) {
      anchorFor.set(session, out.length);
      out.push({ ...node, grouped: 1 });
      continue;
    }
    const open = out[at];
    if (!open) continue;
    out[at] = {
      ...open,
      grouped: (open.grouped ?? 1) + 1,
      // The session's own entry is the one a person recognises, and the one the
      // detail screen can retract from.
      ...(node.kind === "session" ? { opId: node.opId, kind: node.kind } : {}),
      retracted: open.retracted && node.retracted,
      children: [...open.children, ...node.children],
    };
  }
  return out;
}

function sessionSummary(node: AuditNode): string {
  const count = node.grouped ?? 1;
  return count === 1 ? "Sessão registrada" : `Sessão registrada · ${count} registros`;
}

function fieldSummary(node: AuditNode): string {
  const labels = [node.field, ...(node.alsoFields ?? [])]
    .filter((f): f is string => f !== undefined)
    .sort((a, b) => patientFieldOrder(a) - patientFieldOrder(b))
    .map(patientFieldLabel);
  return `Cadastro atualizado: ${labels.join(", ")}`;
}

/** Nests each amendment under the operation it amends. An orphaned amendment still surfaces as its own root, never dropped. */
function buildTree(entries: readonly AuditEntry[]): AuditNode[] {
  const byId = new Map<string, AuditNode>(
    entries.map((entry) => [entry.opId, { ...entry, children: [] }]),
  );
  const roots: AuditNode[] = [];
  for (const entry of entries) {
    const node = byId.get(entry.opId);
    if (!node) continue;
    const parent = entry.amends ? byId.get(entry.amends) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

function formatWhen(at: number): string {
  return new Date(at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

// Unlike other screens, a retracted entry here shows struck through, never absent.
export function PatientAudit() {
  const { id = "" } = useParams();
  const patient = useProjection(patientProfile(id));
  const entries = useProjection(patientAudit(id));
  const names = useProjection(actorNames());
  const devices = useProjection(deviceNames());

  if (!patient) return <p className="p-6 text-text-muted">Paciente não encontrado.</p>;

  const roots = foldSessions(foldCommits(buildTree(entries)));

  return (
    <div>
      <header className="rounded-b-3xl bg-gradient-to-br from-brand-400 via-brand-500 to-brand-700 p-5 pt-14 text-white">
        <BackLink to={`/patients/${id}`} label="Voltar para o paciente" onBrand />
        <h1 className="font-display text-2xl">Histórico de alterações</h1>
        <p className="text-sm opacity-90">{patient.name}</p>
      </header>

      <section className="space-y-3 p-4">
        {roots.length === 0 ? (
          <p className="text-sm text-text-muted">Nenhum registro encontrado.</p>
        ) : (
          <ul className="space-y-3">
            {roots.map((node) => (
              <AuditRow
                key={node.opId}
                node={node}
                names={names}
                devices={devices}
                patientId={id}
              />
            ))}
          </ul>
        )}
        <Link to={`/patients/${id}`} className="block text-center text-sm text-brand-600">
          Voltar ao paciente
        </Link>
      </section>
    </div>
  );
}

function AuditRow({
  node,
  names,
  devices,
  patientId,
}: {
  node: AuditNode;
  names: ReadonlyMap<string, string>;
  devices: ReadonlyMap<string, string>;
  patientId: string;
}) {
  // An unregistered author falls back to the raw id here, in the screen — the
  // projection only ever reports actors the log actually named.
  const author = names.get(node.actor) ?? node.actor;
  return (
    <li>
      <Link
        to={`/patients/${patientId}/history/${node.opId}`}
        className="block rounded-card border border-border bg-surface p-3"
      >
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-text-muted">{formatWhen(node.at)}</p>
          {node.retracted && (
            <span className="rounded-full border border-border bg-surface-muted px-2 py-0.5 text-xs text-text-muted">
              Retratado
            </span>
          )}
        </div>
        <p
          className={`mt-1 text-sm ${
            node.retracted ? "text-text-muted line-through" : "text-text"
          }`}
        >
          {node.grouped !== undefined
            ? sessionSummary(node)
            : node.field !== undefined
              ? fieldSummary(node)
              : node.summary}
        </p>
        {/* Author and device together: makes replication legible — a person and a machine behind each entry. */}
        <p className="mt-1 truncate text-text-muted text-xs">
          {author} · {devices.get(node.replica) ?? "Aparelho sem nome"}
        </p>
      </Link>
      {node.children.length > 0 && (
        <ul className="ml-4 mt-2 space-y-2 border-l border-border pl-3">
          {node.children.map((child) => (
            <AuditRow
              key={child.opId}
              node={child}
              names={names}
              devices={devices}
              patientId={patientId}
            />
          ))}
        </ul>
      )}
    </li>
  );
}
