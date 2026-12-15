import { type ExamPayload, HEMATOLOGY_ANALYTES } from "@multi-class-crdt/schema-oncolight";

const dateInputClass = "mt-1 h-11 w-full min-w-0 rounded-xl border border-border px-3 text-text";
const valueInputClass = "h-11 w-full rounded-xl border border-border px-2 text-sm text-text";

// Values are plain text, never type="number" — a nurse may write "< 500" or "não realizado", stored verbatim.
export function Hematology({
  value,
  onChange,
}: {
  value: ExamPayload;
  onChange: (next: ExamPayload) => void;
}) {
  function setCell(key: string, column: "baseline" | "postChemo", text: string) {
    // values is an open Record; the fallback is just a type-safety net since blankSessionDraft guarantees every key at runtime.
    const current = value.values[key] ?? { baseline: "", postChemo: "" };
    onChange({
      ...value,
      values: { ...value.values, [key]: { ...current, [column]: text } },
    });
  }

  return (
    <div className="space-y-4">
      <p className="text-xs text-text-muted">
        Painel hematológico · valores registrados como digitados, nunca convertidos
      </p>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block min-w-0 text-sm text-text-muted">
          Data da coleta (basal)
          <input
            type="date"
            value={value.baselineDate}
            onChange={(e) => onChange({ ...value, baselineDate: e.target.value })}
            className={dateInputClass}
          />
        </label>
        <label className="block min-w-0 text-sm text-text-muted">
          Data da coleta (pós-QT)
          <input
            type="date"
            value={value.postChemoDate}
            onChange={(e) => onChange({ ...value, postChemoDate: e.target.value })}
            className={dateInputClass}
          />
        </label>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-y-2 text-sm">
          <thead>
            <tr className="text-left text-xs text-text-muted">
              <th scope="col" className="font-normal">
                Analito
              </th>
              <th scope="col" className="min-w-20 font-normal">
                Basal
              </th>
              <th scope="col" className="min-w-20 font-normal">
                Pós-QT
              </th>
            </tr>
          </thead>
          <tbody>
            {HEMATOLOGY_ANALYTES.map((analyte) => {
              const cell = value.values[analyte.key] ?? { baseline: "", postChemo: "" };
              return (
                <tr key={analyte.key}>
                  <th
                    scope="row"
                    className="w-2/5 py-1 pr-3 text-left align-middle text-xs font-normal leading-tight text-text"
                  >
                    {analyte.label}
                  </th>
                  <td className="pr-1">
                    <input
                      type="text"
                      aria-label={`${analyte.label} (basal)`}
                      value={cell.baseline}
                      onChange={(e) => setCell(analyte.key, "baseline", e.target.value)}
                      className={valueInputClass}
                    />
                  </td>
                  <td>
                    <input
                      type="text"
                      aria-label={`${analyte.label} (pós-QT)`}
                      value={cell.postChemo}
                      onChange={(e) => setCell(analyte.key, "postChemo", e.target.value)}
                      className={valueInputClass}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
