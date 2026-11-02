import type { FieldDef } from "./patient-fields.js";

const BOX = "mt-1 w-full rounded-xl border border-border px-3 text-text";

/** One field of the clinical record, rendered the same way wherever it is edited. */
export function PatientField({
  def,
  value,
  onChange,
}: {
  def: FieldDef;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = `campo-${def.field}`;

  return (
    <div>
      <label htmlFor={id} className="block text-sm text-text-muted">
        {def.label}
      </label>
      {def.options ? (
        <select
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={`${BOX} h-11`}
        >
          <option value="">Não informado</option>
          {def.options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : def.type === "textarea" ? (
        <textarea
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          rows={3}
          className={`${BOX} py-2`}
        />
      ) : (
        <input
          id={id}
          type={def.type ?? "text"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={`${BOX} h-11`}
        />
      )}
    </div>
  );
}
