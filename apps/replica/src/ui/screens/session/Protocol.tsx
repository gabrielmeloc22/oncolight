import {
  type ApplicationPayload,
  blankApplication,
  LASER_SITES,
  UNANSWERED,
} from "@multi-class-crdt/schema-oncolight";

const inputClass = "mt-1 h-11 w-full rounded-xl border border-border px-3 text-text";

// value's first LASER_SITES.length entries are the fixed catalog; the rest are custom sites, seeded with a default name so none reaches the log with an empty site.
// Keyed by index, not site (user-editable) — safe because value is append-only.
export function Protocol({
  value,
  onChange,
}: {
  value: readonly ApplicationPayload[];
  onChange: (next: readonly ApplicationPayload[]) => void;
}) {
  function updateApplication(index: number, patch: Partial<ApplicationPayload>) {
    onChange(
      value.map((application, i) => (i === index ? { ...application, ...patch } : application)),
    );
  }

  function addCustomSite() {
    const customCount = value.length - LASER_SITES.length;
    onChange([...value, blankApplication(`Sítio personalizado ${customCount + 1}`)]);
  }

  return (
    <div className="space-y-6">
      <p className="text-xs text-text-muted">
        Um evento por sítio preenchido — dose, técnica e laser não são compartilhados entre linhas.
      </p>

      {value.map((application, index) => {
        const isCustom = index >= LASER_SITES.length;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: value is append-only, see the doc comment above.
          <fieldset key={index} className="space-y-3 rounded-xl border border-border p-3">
            <legend className="px-1 text-sm font-medium text-text">{application.site}</legend>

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
              <legend className="mb-2 text-sm text-text">Tipo de laser</legend>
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

      <button
        type="button"
        onClick={addCustomSite}
        className="h-12 w-full rounded-xl border border-dashed border-border text-sm font-medium text-text"
      >
        + Adicionar sítio personalizado
      </button>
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
      className={`min-h-14 rounded-xl border px-2 py-2 text-sm font-medium leading-tight ${
        selected ? "border-brand-500 bg-brand-50 text-brand-700" : "border-border text-text"
      }`}
    >
      {label}
    </button>
  );
}
