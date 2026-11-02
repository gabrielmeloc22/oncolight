import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { useNavigate } from "react-router";

export function ScreenHeader({
  title,
  subtitle,
  actions,
  backLabel = "Voltar",
  onBack,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  backLabel?: string;
  onBack?: (() => void) | undefined;
}) {
  const navigate = useNavigate();

  return (
    <header className="border-border-subtle border-b bg-surface px-5 pt-14 pb-4">
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={backLabel}
          onClick={() => (onBack ? onBack() : navigate(-1))}
          className="-ml-2 flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
        >
          <ArrowLeft className="h-5 w-5 text-text-body" aria-hidden />
        </button>
        <h1 className="min-w-0 flex-1 font-display font-medium text-2xl text-text leading-9">
          {title}
        </h1>
        {actions}
      </div>
      {subtitle && <p className="px-1 pt-2 text-sm text-text-muted leading-5">{subtitle}</p>}
    </header>
  );
}
