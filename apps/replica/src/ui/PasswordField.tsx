import { Eye, EyeOff } from "lucide-react";

/** A typo here seals records under a key nobody knows, with no reset — hence the confirm field and reveal toggle. */
export function PasswordField({
  id,
  label,
  reveals,
  value,
  onChange,
  visible,
  onToggle,
}: {
  id: string;
  label: string;
  /** Names this field in the toggle's accessible label. */
  reveals: string;
  value: string;
  onChange: (next: string) => void;
  visible: boolean;
  onToggle: () => void;
}) {
  return (
    <div>
      <label htmlFor={id} className="text-sm">
        {label}
      </label>
      <div className="relative mt-1">
        <input
          id={id}
          type={visible ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          required
          minLength={12}
          className="h-11 w-full rounded-xl border border-border px-3 pr-12"
        />
        <button
          type="button"
          onClick={onToggle}
          aria-label={`${visible ? "Ocultar" : "Mostrar"} ${reveals}`}
          className="absolute inset-y-0 right-0 flex w-12 items-center justify-center text-text-muted"
        >
          {visible ? (
            <EyeOff className="h-5 w-5" aria-hidden />
          ) : (
            <Eye className="h-5 w-5" aria-hidden />
          )}
        </button>
      </div>
    </div>
  );
}
