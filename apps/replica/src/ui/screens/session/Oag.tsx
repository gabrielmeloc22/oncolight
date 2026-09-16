import { OAG_CATEGORIES, type OagPayload, oagTotal } from "@multi-class-crdt/schema-oncolight";

// Every category starts UNANSWERED — opening this section must never select a score for anyone.
export function Oag({
  value,
  onChange,
}: {
  value: OagPayload;
  onChange: (next: OagPayload) => void;
}) {
  function setScore(key: string, score: 1 | 2 | 3) {
    onChange({ ...value, scores: { ...value.scores, [key]: score } });
  }

  const total = oagTotal(value.scores);

  return (
    <div className="space-y-5">
      <p className="text-xs text-text-muted">Eilers et al., 1988 · escore 1 a 3 por categoria</p>

      {OAG_CATEGORIES.map((category) => (
        <fieldset key={category.key}>
          <legend className="mb-2 text-sm text-text">{category.label}</legend>
          <div className="space-y-1.5">
            {category.scores.map((description, index) => {
              const score = (index + 1) as 1 | 2 | 3;
              const selected = value.scores[category.key] === score;
              return (
                <button
                  key={score}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setScore(category.key, score)}
                  className={`w-full rounded-xl border p-2.5 text-left text-xs leading-snug ${
                    selected
                      ? "border-brand-500 bg-brand-50 text-brand-700"
                      : "border-border text-text"
                  }`}
                >
                  {description}
                </button>
              );
            })}
          </div>
        </fieldset>
      ))}

      <div className="flex items-center justify-between rounded-xl bg-brand-50 p-3 text-sm text-brand-700">
        <span>Total OAG</span>
        <span>{total !== undefined ? `${total} / 24` : "—"}</span>
      </div>

      <label className="block text-sm text-text-muted">
        Observações
        <textarea
          value={value.notes}
          onChange={(e) => onChange({ ...value, notes: e.target.value })}
          rows={3}
          className="mt-1 w-full rounded-xl border border-border px-3 py-2 text-text"
        />
      </label>
    </div>
  );
}
