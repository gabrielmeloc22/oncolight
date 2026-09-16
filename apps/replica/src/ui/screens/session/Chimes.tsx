import {
  CHIMES_FACES,
  CHIMES_QUESTIONS,
  type ChimesPayload,
  UNANSWERED,
} from "@multi-class-crdt/schema-oncolight";

// Faces let a child point before they can describe pain; 0 ("Sem dor") is compared with ===, never coerced, so it can't look like an unanswered question.
// Clears medicationForMouthPain when tookMedication flips back to false, avoiding a leftover contradictory answer.
// Touch targets are kept large — this screen is used with gloves, at the bedside.
export function Chimes({
  value,
  onChange,
}: {
  value: ChimesPayload;
  onChange: (next: ChimesPayload) => void;
}) {
  function setAnswer(key: string, face: number) {
    onChange({ ...value, answers: { ...value.answers, [key]: face } });
  }

  function setTookMedication(tookMedication: boolean) {
    onChange({
      ...value,
      tookMedication,
      medicationForMouthPain: tookMedication ? value.medicationForMouthPain : UNANSWERED,
    });
  }

  return (
    <div className="space-y-6">
      <p className="text-xs text-text-muted">ChIMES · escala de faces, 0 a 5 por pergunta</p>

      {CHIMES_QUESTIONS.map((question) => (
        <fieldset key={question.key}>
          <legend className="mb-2 text-sm text-text">{question.label}</legend>
          <div className="grid grid-cols-3 gap-2">
            {CHIMES_FACES.map((face) => {
              const selected = value.answers[question.key] === face.value;
              return (
                <button
                  key={face.value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setAnswer(question.key, face.value)}
                  className={`flex min-h-20 flex-col items-center justify-center gap-1 rounded-xl border p-2 text-center ${
                    selected
                      ? "border-brand-500 bg-brand-50 text-brand-700"
                      : "border-border text-text"
                  }`}
                >
                  <span aria-hidden className="text-2xl">
                    {face.emoji}
                  </span>
                  <span className="text-xs leading-snug">{face.label}</span>
                </button>
              );
            })}
          </div>
        </fieldset>
      ))}

      <fieldset>
        <legend className="mb-2 text-sm text-text">Tomou alguma medicação hoje?</legend>
        <div className="grid grid-cols-2 gap-2">
          <ToggleButton
            label="Sim"
            selected={value.tookMedication === true}
            onClick={() => setTookMedication(true)}
          />
          <ToggleButton
            label="Não"
            selected={value.tookMedication === false}
            onClick={() => setTookMedication(false)}
          />
        </div>
      </fieldset>

      {value.tookMedication === true && (
        <fieldset>
          <legend className="mb-2 text-sm text-text">Essa medicação foi para dor na boca?</legend>
          <div className="grid grid-cols-2 gap-2">
            <ToggleButton
              label="Sim"
              selected={value.medicationForMouthPain === true}
              onClick={() => onChange({ ...value, medicationForMouthPain: true })}
            />
            <ToggleButton
              label="Não"
              selected={value.medicationForMouthPain === false}
              onClick={() => onChange({ ...value, medicationForMouthPain: false })}
            />
          </div>
        </fieldset>
      )}

      <fieldset>
        <legend className="mb-2 text-sm text-text">
          O adulto responsável percebe alguma ferida na boca da criança?
        </legend>
        <div className="grid grid-cols-3 gap-2">
          <ToggleButton
            label="Sim"
            selected={value.adultSeesSore === "sim"}
            onClick={() => onChange({ ...value, adultSeesSore: "sim" })}
          />
          <ToggleButton
            label="Não"
            selected={value.adultSeesSore === "nao"}
            onClick={() => onChange({ ...value, adultSeesSore: "nao" })}
          />
          <ToggleButton
            label="Não sei"
            selected={value.adultSeesSore === "nao_sei"}
            onClick={() => onChange({ ...value, adultSeesSore: "nao_sei" })}
          />
        </div>
      </fieldset>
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
