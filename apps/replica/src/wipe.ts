import { forgetVault } from "./auth/vault.js";
import { clearDrafts } from "./drafts/store.js";
import { deleteCursorDatabase } from "./storage/cursors.js";
import { deleteDatabase } from "./storage/dexie.js";

/**
 * Everything this device holds, except the id that names it. Keeping the id is
 * what stops a device whose access was withdrawn from coming back as a new one.
 *
 * Best effort by nature: it runs in a browser that can be closed mid-way, and a
 * store that refuses to be deleted must not stop the others from going.
 */
export async function wipeThisDevice(): Promise<void> {
  const steps: readonly (() => unknown)[] = [
    forgetVault,
    clearDrafts,
    deleteDatabase,
    deleteCursorDatabase,
  ];
  for (const step of steps) {
    try {
      await step();
    } catch (reason) {
      console.error("wipe: a store refused to be cleared —", reason);
    }
  }
}
