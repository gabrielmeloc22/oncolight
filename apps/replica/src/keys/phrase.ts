import { keyFromPhrase, sealText, wrapKey } from "@multi-class-crdt/envelope";
import { DEFAULT_ITERATIONS, type Vault } from "../auth/vault.js";
import { mediadorBaseUrl } from "../mediador-url.js";
import { BIP39_PT } from "./bip39-pt.js";
import { importWorkspaceKey } from "./workspace-keys.js";

const WORDS_PER_PHRASE = 6;
// The list has exactly 2048 (2^11) entries, so masking a random 16-bit value to its
// low 11 bits picks a word with no bias and no need for rejection sampling.
const WORD_MASK = BIP39_PT.length - 1;

/** Six words from a list of 2048: ~66 bits, and speakable aloud. */
export function generatePhrase(): string {
  const picks = new Uint16Array(WORDS_PER_PHRASE);
  crypto.getRandomValues(picks);
  return Array.from(picks, (v) => BIP39_PT[v & WORD_MASK]).join(" ");
}

export type AdmissionPayload = {
  readonly wrappedWorkspaceKey: string;
  readonly salt: string;
  readonly sealedGrant: string;
  readonly actorId: string;
  readonly actorName: string;
  readonly mediadorUrl: string;
  readonly epoch: number;
};

function randomSalt(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

/**
 * Builds the code A shows B. Both the workspace key and the admission grant are
 * sealed under a key derived from a fresh spoken phrase, so a photographed code
 * admits nothing on its own: the mediador will not redeem a grant nobody can read.
 * `grant` is already obtained from the mediador by the caller — this function makes
 * no network call of its own.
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
      sealedGrant: await sealText(grant, phraseKey),
      actorId: vault.actorId,
      actorName: vault.actorName,
      mediadorUrl: vault.mediadorUrl ?? mediadorBaseUrl(),
      epoch: vault.epoch,
    },
  };
}
