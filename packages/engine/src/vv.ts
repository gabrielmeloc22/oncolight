export type VersionVector = Readonly<Record<string, number>>;

export const EMPTY_VV: VersionVector = Object.freeze({});

export function bump(vv: VersionVector, replica: string): VersionVector {
  return { ...vv, [replica]: (vv[replica] ?? 0) + 1 };
}

export function joinVV(a: VersionVector, b: VersionVector): VersionVector {
  const out: Record<string, number> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    out[k] = Math.max(out[k] ?? 0, v);
  }
  return out;
}

export type Ordering = "before" | "after" | "equal" | "concurrent";

export function compareVV(a: VersionVector, b: VersionVector): Ordering {
  let someGreater = false;
  let someLesser = false;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[k] ?? 0;
    const y = b[k] ?? 0;
    if (x > y) someGreater = true;
    if (x < y) someLesser = true;
  }
  if (someGreater && someLesser) return "concurrent";
  if (someGreater) return "after";
  if (someLesser) return "before";
  return "equal";
}
