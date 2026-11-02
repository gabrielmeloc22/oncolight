import {
  FUNDAMENTAL_LESIONS,
  type LesionsPayload,
  MUCOSITIS_GRADES,
  UNANSWERED,
} from "@multi-class-crdt/schema-oncolight";

// mucositisGrade starts UNANSWERED, not 0 — grade 0 is a real clinical finding, distinct from unanswered.
export function Lesions({
  value,
  onChange,
}: {
  value: LesionsPayload;
  onChange: (next: LesionsPayload) => void;
}) {
  function toggleFundamental(lesion: string) {
    const isSelected = value.fundamental.includes(lesion);
    onChange({
      ...value,
      fundamental: isSelected
        ? value.fundamental.filter((l) => l !== lesion)
        : [...value.fundamental, lesion],
    });
  }

  return (
    <div className="space-y-4">
      <fieldset>
        <legend className="text-sm text-text-muted">Lesões fundamentais</legend>
        <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1">
          {FUNDAMENTAL_LESIONS.map((lesion) => (
            <label
              key={lesion}
              className="-mx-2 flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-2 text-sm text-text"
            >
              <input
                type="checkbox"
                checked={value.fundamental.includes(lesion)}
                onChange={() => toggleFundamental(lesion)}
                className="h-5 w-5 shrink-0 accent-brand-500"
              />
              {lesion}
            </label>
          ))}
        </div>
        <label className="mt-2 flex items-center gap-2 text-sm text-text">
          Outro
          <input
            type="text"
            value={value.other}
            onChange={(e) => onChange({ ...value, other: e.target.value })}
            placeholder="Especificar"
            className="h-9 flex-1 rounded-xl border border-border px-3 text-sm text-text"
          />
        </label>
      </fieldset>

      <label className="block text-sm text-text-muted">
        Grau de mucosite oral (0–4)
        <select
          value={value.mucositisGrade === UNANSWERED ? "" : String(value.mucositisGrade)}
          onChange={(e) =>
            onChange({
              ...value,
              mucositisGrade:
                e.target.value === "" ? UNANSWERED : (Number(e.target.value) as 0 | 1 | 2 | 3 | 4),
            })
          }
          className="mt-1 h-11 w-full rounded-xl border border-border px-3 text-text"
        >
          <option value="" disabled>
            Selecionar
          </option>
          {MUCOSITIS_GRADES.map((g) => (
            <option key={g.grade} value={g.grade}>
              {g.label}
            </option>
          ))}
        </select>
      </label>

      <label className="block text-sm text-text-muted">
        Descrição da(s) lesão(ões)
        <textarea
          value={value.description}
          onChange={(e) => onChange({ ...value, description: e.target.value })}
          rows={3}
          className="mt-1 w-full rounded-xl border border-border px-3 py-2 text-text"
        />
      </label>
    </div>
  );
}
