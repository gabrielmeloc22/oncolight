import {
  type ApplicationPayload,
  blankApplication,
  LASER_SITES,
  UNANSWERED,
} from "@multi-class-crdt/schema-oncolight";
import { Plus, X } from "lucide-react";

const inputClass = "mt-1 h-11 w-full rounded-xl border border-border px-3 text-text";

const CUSTOM = "__custom__";

const CATALOG: readonly string[] = LASER_SITES;

export function Protocol({
  value,
  onChange,
}: {
  value: readonly ApplicationPayload[];
  onChange: (next: readonly ApplicationPayload[]) => void;
}) {
  const used = new Set(value.map((a) => a.site));
  const available = LASER_SITES.filter((site) => !used.has(site));

  function updateApplication(index: number, patch: Partial<ApplicationPayload>) {
    onChange(
      value.map((application, i) => (i === index ? { ...application, ...patch } : application)),
    );
  }

  function addSite(choice: string) {
    if (choice === "") return;
    if (choice === CUSTOM) {
      const customCount = value.filter((a) => !CATALOG.includes(a.site)).length;
      onChange([...value, blankApplication(`Sítio personalizado ${customCount + 1}`)]);
      return;
    }
    onChange([...value, blankApplication(choice)]);
  }

  function removeSite(index: number) {
    onChange(value.filter((_, i) => i !== index));
  }

  return (
    <div className="space-y-4">
      <p className="text-text-muted text-xs">
        Adicione apenas os sítios irradiados. Cada um vira um registro próprio, com a sua dose,
        técnica e laser.
      </p>

      {value.map((application, index) => {
        const isCustom = !CATALOG.includes(application.site);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: the site name is editable, so it is not a stable key.
          <fieldset key={index} className="space-y-3 rounded-xl border border-border p-3">
            <div className="flex items-center justify-between gap-2">
              <legend className="px-1 font-medium text-sm text-text">{application.site}</legend>
              <button
                type="button"
                onClick={() => removeSite(index)}
                aria-label={`Remover ${application.site}`}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-text-muted"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>

            {isCustom && (
              <label className="block text-sm text-text-muted">
                Nome do sítio
                <input
                  type="text"
                  value={application.site}
                  onChange={(e) => updateApplication(index, { site: e.target.value })}
                  className={inputClass}
                />
              </label>
            )}

            <div className="grid grid-cols-2 gap-2">
              <label className="block text-sm text-text-muted">
                Número de pontos
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={application.points === UNANSWERED ? "" : String(application.points)}
                  onChange={(e) =>
                    updateApplication(index, {
                      points: e.target.value === "" ? UNANSWERED : Number(e.target.value),
                    })
                  }
                  className={inputClass}
                />
              </label>

              <label className="block text-sm text-text-muted">
                Dose (J)
                <input
                  type="number"
                  min="0"
                  step="0.1"
                  value={
                    application.doseJoules === UNANSWERED ? "" : String(application.doseJoules)
                  }
                  onChange={(e) =>
                    updateApplication(index, {
                      doseJoules: e.target.value === "" ? UNANSWERED : Number(e.target.value),
                    })
                  }
                  className={inputClass}
                />
              </label>
            </div>

            <fieldset>
              <legend className="mb-2 text-sm text-text">Técnica</legend>
              <div className="grid grid-cols-2 gap-2">
                <ToggleButton
                  label="Contínuo"
                  selected={application.technique === "continuo"}
                  onClick={() => updateApplication(index, { technique: "continuo" })}
                />
                <ToggleButton
                  label="Varredura"
                  selected={application.technique === "varredura"}
                  onClick={() => updateApplication(index, { technique: "varredura" })}
                />
              </div>
            </fieldset>

            <fieldset>
              <legend className="mb-2 text-sm text-text">Tipo de aplicação</legend>
              <div className="grid grid-cols-2 gap-2">
                <ToggleButton
                  label="Vermelho (660 nm)"
                  selected={application.laser === "vermelho_660"}
                  onClick={() => updateApplication(index, { laser: "vermelho_660" })}
                />
                <ToggleButton
                  label="Infravermelho (808 nm)"
                  selected={application.laser === "infravermelho_808"}
                  onClick={() => updateApplication(index, { laser: "infravermelho_808" })}
                />
                <ToggleButton
                  label="aPDT"
                  selected={application.laser === "apdt"}
                  onClick={() => updateApplication(index, { laser: "apdt" })}
                />
              </div>
            </fieldset>

            <label className="block text-sm text-text-muted">
              Lesão alvo
              <input
                type="text"
                value={application.targetLesion}
                onChange={(e) => updateApplication(index, { targetLesion: e.target.value })}
                className={inputClass}
              />
            </label>

            <label className="block text-sm text-text-muted">
              Observações
              <textarea
                value={application.notes}
                onChange={(e) => updateApplication(index, { notes: e.target.value })}
                rows={2}
                className="mt-1 w-full rounded-xl border border-border px-3 py-2 text-text"
              />
            </label>
          </fieldset>
        );
      })}

      {value.length === 0 && (
        <p className="rounded-xl border border-border border-dashed p-4 text-center text-sm text-text-muted">
          Nenhum sítio adicionado ainda.
        </p>
      )}

      <label className="block text-sm text-text-muted">
        Adicionar sítio
        <div className="mt-1 flex items-center gap-2">
          <Plus className="h-4 w-4 shrink-0 text-brand-700" aria-hidden />
          <select
            value=""
            onChange={(e) => addSite(e.target.value)}
            className="h-11 flex-1 rounded-xl border border-border px-3 text-text"
          >
            <option value="">Escolher um sítio</option>
            {available.map((site) => (
              <option key={site} value={site}>
                {site}
              </option>
            ))}
            <option value={CUSTOM}>Outro sítio…</option>
          </select>
        </div>
      </label>
    </div>
  );
}

function ToggleButton({
  label,
  selected,
  onClick,
}: {
  label: string;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={`min-h-14 rounded-xl border px-2 py-2 font-medium text-sm leading-tight ${
        selected ? "border-brand-500 bg-brand-50 text-brand-700" : "border-border text-text"
      }`}
    >
      {label}
    </button>
  );
}
