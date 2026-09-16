import {
  GENERAL_SIGNS,
  type GeneralSignKey,
  type GeneralSignsPayload,
} from "@multi-class-crdt/schema-oncolight";

// Every sign starts UNANSWERED, not "normal" — a real "normal" observation and the absence of one must stay distinct.
// Touch targets are kept large — this screen is used with gloves, at the bedside.
export function GeneralSigns({
  value,
  onChange,
}: {
  value: GeneralSignsPayload;
  onChange: (next: GeneralSignsPayload) => void;
}) {
  function setState(key: GeneralSignKey, state: "normal" | "alterado") {
    const current = value.signs[key];
    onChange({ ...value, signs: { ...value.signs, [key]: { ...current, state } } });
  }

  function setNotes(key: GeneralSignKey, notes: string) {
    const current = value.signs[key];
    onChange({ ...value, signs: { ...value.signs, [key]: { ...current, notes } } });
  }

  return (
    <div className="space-y-5">
      {GENERAL_SIGNS.map((sign) => {
        const current = value.signs[sign.key];
        return (
          <fieldset key={sign.key}>
            <legend className="mb-2 text-sm text-text">{sign.label}</legend>
            <div className="grid grid-cols-2 gap-2">
              <ToggleButton
                label="Normal"
                selected={current.state === "normal"}
                onClick={() => setState(sign.key, "normal")}
              />
              <ToggleButton
                label="Alterado"
                selected={current.state === "alterado"}
                onClick={() => setState(sign.key, "alterado")}
              />
            </div>
            <label className="mt-2 block text-sm text-text-muted">
              Observações
              <input
                type="text"
                value={current.notes}
                onChange={(e) => setNotes(sign.key, e.target.value)}
                className="mt-1 h-11 w-full rounded-xl border border-border px-3 text-text"
              />
            </label>
          </fieldset>
        );
      })}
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
