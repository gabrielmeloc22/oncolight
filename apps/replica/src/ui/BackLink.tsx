import { ArrowLeft } from "lucide-react";
import { Link } from "react-router";

// Anchored to a named parent route, never navigate(-1) — history isn't reliable (a saved session redirects to the patient; a shared link has none).
// 44px for gloved use at a bedside — also iOS's minimum recommended target.
export function BackLink({
  to,
  label,
  onBrand = false,
}: {
  to: string;
  label: string;
  /** White, for the purple headers; muted otherwise. */
  onBrand?: boolean;
}) {
  return (
    <Link
      to={to}
      aria-label={label}
      className={`-ml-2 mb-1 inline-flex h-11 w-11 items-center justify-center rounded-full ${
        onBrand ? "text-white" : "text-text-muted"
      }`}
    >
      <ArrowLeft className="h-5 w-5" aria-hidden />
    </Link>
  );
}
