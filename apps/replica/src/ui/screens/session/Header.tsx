import type { SessionPayload } from "@multi-class-crdt/schema-oncolight";
import { ACCEPTABILITY_LABELS, INDICATION_LABELS, sessionFieldLabel } from "./session-fields.js";

const ACCEPTABILITY_OPTIONS = Object.keys(
  ACCEPTABILITY_LABELS,
) as SessionPayload["acceptability"][];

const inputClass = "mt-1 h-11 w-full rounded-xl border border-border px-3 text-text";

// Patient age is deliberately absent from this header — it's a projection, never a stored field.
export function Header({
  value,
  onChange,
}: {
  value: SessionPayload;
  onChange: (next: SessionPayload) => void;
}) {
  function set<K extends keyof SessionPayload>(field: K, fieldValue: SessionPayload[K]) {
    onChange({ ...value, [field]: fieldValue });
  }

  return (
    <div className="space-y-3">
      <label className="block text-sm text-text-muted">
        {sessionFieldLabel("date")}
        <input
          type="date"
          value={value.date}
          onChange={(e) => set("date", e.target.value)}
          className={inputClass}
        />
      </label>

      <label className="block text-sm text-text-muted">
        {sessionFieldLabel("practitioner")}
        <input
          type="text"
          value={value.practitioner}
          onChange={(e) => set("practitioner", e.target.value)}
          className={inputClass}
        />
      </label>

      <label className="block text-sm text-text-muted">
        {sessionFieldLabel("complaint")}
        <input
          type="text"
          value={value.complaint}
          onChange={(e) => set("complaint", e.target.value)}
          className={inputClass}
        />
      </label>

      <fieldset>
        <legend className="text-sm text-text-muted">{sessionFieldLabel("indication")}</legend>
        <div className="mt-2 flex gap-4">
          <label className="flex items-center gap-2 text-sm text-text">
            <input
              type="radio"
              name="indication"
              value="tratamento"
              checked={value.indication === "tratamento"}
              onChange={() => set("indication", "tratamento")}
            />
            {INDICATION_LABELS.tratamento}
          </label>
          <label className="flex items-center gap-2 text-sm text-text">
            <input
              type="radio"
              name="indication"
              value="profilaxia"
              checked={value.indication === "profilaxia"}
              onChange={() => set("indication", "profilaxia")}
            />
            {INDICATION_LABELS.profilaxia}
          </label>
        </div>
      </fieldset>

      <label className="block text-sm text-text-muted">
        {sessionFieldLabel("acceptability")}
        <select
          value={value.acceptability}
          onChange={(e) => set("acceptability", e.target.value as SessionPayload["acceptability"])}
          className={inputClass}
        >
          {ACCEPTABILITY_OPTIONS.map((option) => (
            <option key={option} value={option}>
              {ACCEPTABILITY_LABELS[option]}
            </option>
          ))}
        </select>
      </label>

      <label className="block text-sm text-text-muted">
        {sessionFieldLabel("oralHygiene")}
        <input
          type="text"
          value={value.oralHygiene}
          onChange={(e) => set("oralHygiene", e.target.value)}
          className={inputClass}
        />
      </label>

      <label className="block text-sm text-text-muted">
        {sessionFieldLabel("notes")}
        <textarea
          value={value.notes}
          onChange={(e) => set("notes", e.target.value)}
          rows={3}
          className="mt-1 w-full rounded-xl border border-border px-3 py-2 text-text"
        />
      </label>
    </div>
  );
}
