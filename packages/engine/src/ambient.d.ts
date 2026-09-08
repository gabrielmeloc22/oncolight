/** Minimal ambient declaration for `crypto.getRandomValues` — only the surface the engine uses. */
declare const crypto: {
  getRandomValues(array: Uint8Array): Uint8Array;
};
