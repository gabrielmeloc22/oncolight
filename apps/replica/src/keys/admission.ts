import type { Vault } from "../auth/vault.js";
import { mediadorBaseUrl } from "../mediador-url.js";

export type AdmissionPayload = {
  readonly workspaceKey: string;
  readonly grant: string;
  readonly actorId: string;
  readonly actorName: string;
  readonly mediadorUrl: string;
  readonly epoch: number;
};

/**
 * The whole of what a joining device needs: the key the record is written under
 * and the grant that buys it a token. Reading the code is therefore joining the
 * team, which is why the mediador spends it once and expires it in minutes, and
 * why the screen that shows it says to show it face to face.
 */
export function buildAdmission(vault: Vault, grant: string): AdmissionPayload {
  return {
    workspaceKey: vault.workspaceKey,
    grant,
    actorId: vault.actorId,
    actorName: vault.actorName,
    mediadorUrl: vault.mediadorUrl ?? mediadorBaseUrl(),
    epoch: vault.epoch,
  };
}

/** A camera reads whatever is in front of it, so nothing is a payload until every field is. */
export function parseAdmission(text: string): AdmissionPayload | undefined {
  try {
    const v = JSON.parse(text) as Partial<AdmissionPayload>;
    if (
      typeof v.workspaceKey === "string" &&
      typeof v.grant === "string" &&
      typeof v.actorId === "string" &&
      typeof v.actorName === "string" &&
      typeof v.mediadorUrl === "string" &&
      typeof v.epoch === "number"
    ) {
      return v as AdmissionPayload;
    }
    return undefined;
  } catch {
    return undefined;
  }
}
