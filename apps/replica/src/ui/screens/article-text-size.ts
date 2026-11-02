/** The three reading sizes the article's − A + control steps through. */
export const TEXT_SIZES = ["pequeno", "normal", "grande"] as const;

export type TextSize = (typeof TEXT_SIZES)[number];

/** Tailwind classes per size, applied to the article's paragraphs. */
export const TEXT_SIZE_CLASS: Record<TextSize, string> = {
  pequeno: "text-sm leading-6",
  normal: "text-base leading-[26px]",
  grande: "text-lg leading-8",
};

const STORAGE_KEY = "oncolight.tamanho-do-texto";

function isTextSize(value: unknown): value is TextSize {
  return TEXT_SIZES.includes(value as TextSize);
}

/**
 * A per-device reading preference, so it is kept in browser storage rather than
 * in the log: it is nobody else's business which size this nurse reads at.
 * Storage can throw in a private window, which must not stop the screen.
 */
export function readTextSize(): TextSize {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return isTextSize(stored) ? stored : "normal";
  } catch {
    return "normal";
  }
}

export function saveTextSize(size: TextSize): void {
  try {
    localStorage.setItem(STORAGE_KEY, size);
  } catch {
    // A device that cannot persist the choice still honours it for this visit.
  }
}

/** The next size in `direction`, stopping at either end rather than wrapping. */
export function stepTextSize(size: TextSize, direction: 1 | -1): TextSize {
  const next = TEXT_SIZES.indexOf(size) + direction;
  return TEXT_SIZES[Math.min(Math.max(next, 0), TEXT_SIZES.length - 1)] ?? size;
}
