// Drawn with currentColor so it works on both the white login screen and the purple header without a second asset.
export function Logo({ className = "h-8 w-8" }: { className?: string }) {
  return (
    <svg viewBox="0 0 512 512" className={className} role="img" aria-label="OncoLight" fill="none">
      <circle cx="256" cy="256" r="170" stroke="currentColor" strokeWidth="18.5" opacity="0.22" />
      <circle cx="256" cy="256" r="111" stroke="currentColor" strokeWidth="18.5" opacity="0.45" />
      <circle cx="256" cy="256" r="52" fill="currentColor" />
    </svg>
  );
}
