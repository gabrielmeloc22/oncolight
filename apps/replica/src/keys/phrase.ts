import { keyFromPhrase, wrapKey } from "@multi-class-crdt/envelope";
import { DEFAULT_ITERATIONS, type Vault } from "../auth/vault.js";
import { BIP39_PT } from "./bip39-pt.js";
import { importWorkspaceKey } from "./workspace-keys.js";

const WORDS_PER_PHRASE = 6;
// The list has exactly 2048 (2^11) entries, so masking a random 16-bit value to its
// low 11 bits picks a word with no bias and no need for rejection sampling.
const WORD_MASK = BIP39_PT.length - 1;

/** Seis palavras de uma lista de 2048 — ~66 bits, falável em voz alta. */
export function generatePhrase(): string {
  const picks = new Uint16Array(WORDS_PER_PHRASE);
  crypto.getRandomValues(picks);
  return Array.from(picks, (v) => BIP39_PT[v & WORD_MASK]).join(" ");
}

export type AdmissionPayload = {
  readonly wrappedWorkspaceKey: string;
  readonly salt: string;
  readonly grant: string;
  readonly actorId: string;
  readonly actorName: string;
  readonly mediadorUrl: string;
  readonly epoch: number;
};

function randomSalt(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

// Mirrors Login.tsx / sync-context.tsx: whoever joins must land on the same mediador this device already uses.
function mediadorBaseUrl(): string {
  return import.meta.env.VITE_MEDIADOR_URL ?? window.location.origin;
}

/**
 * Builds the code A shows B: the workspace key wrapped under a key derived from a
 * fresh spoken phrase, never the key itself. `grant` is already obtained from the
 * mediador by the caller — this function makes no network call of its own.
 */
export async function buildAdmission(
  vault: Vault,
  grant: string,
): Promise<{ readonly payload: AdmissionPayload; readonly phrase: string }> {
  const phrase = generatePhrase();
  const salt = randomSalt();
  const workspace = await importWorkspaceKey(vault.workspaceKey);
  const phraseKey = await keyFromPhrase(phrase, salt, DEFAULT_ITERATIONS);
  const wrappedWorkspaceKey = await wrapKey(workspace, phraseKey);

  return {
    phrase,
    payload: {
      wrappedWorkspaceKey,
      salt,
      grant,
      actorId: vault.actorId,
      actorName: vault.actorName,
      mediadorUrl: mediadorBaseUrl(),
      epoch: vault.epoch,
    },
  };
}
