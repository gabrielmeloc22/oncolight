import { EMPTY_VV, type OpId } from "@multi-class-crdt/engine";
import {
  createExchange,
  type Divergence,
  type ExchangeDeps,
  PullInterruptedError,
  type PullResult,
  RevokedError,
  type VersionVector,
} from "@multi-class-crdt/exchange";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import type { Vault } from "./auth/vault.js";
import { deleteBlobs } from "./drafts/store.js";
import { useRecord, useReplication } from "./engine-context.js";
import { cryptoDeps } from "./keys/workspace-keys.js";
import { mediadorBaseUrl } from "./mediador-url.js";
import { createPhotoSync, type PhotoSyncResult } from "./photos/sync.js";
import { dexieCursorStore } from "./storage/cursors.js";

const SYNC_INTERVAL_MS = 5 * 60 * 1000;

// pendingToPublish and divergences are derived from the log on every render, not cached;
// gaps is null until the first pull, and unreadable only accumulates.
export type SyncState =
  | { readonly status: "not-registered"; readonly pendingToPublish: number }
  | {
      readonly status: "ready";
      readonly pendingToPublish: number;
      readonly divergences: readonly Divergence[];
      readonly gaps: Readonly<Record<string, number>> | null;
      readonly unreadable: number;
      readonly syncing: boolean;
      readonly lastError: string | null;
      /** The last photograph pass of this session; null until one has run. */
      readonly photos: PhotoSyncResult | null;
      /**
       * Fetches one photograph, for a screen that is about to show it. The pass
       * above only sends, so this is the only way one arrives from elsewhere.
       */
      readonly fetchPhoto: (name: string) => Promise<boolean>;
      readonly syncNow: () => Promise<void>;
      /**
       * Erases operations everywhere: the mediador stops carrying them and
       * refuses them back, and this device drops its own copies. Answers with
       * pt-BR copy instead of throwing, the way `lastError` does.
       */
      readonly erase: (opIds: readonly OpId[]) => Promise<EraseOutcome>;
    };

export type EraseOutcome = { readonly ok: true } | { readonly ok: false; readonly error: string };

// Infrastructure, not a patient's record — mirrors the kind check divergenceReview
// applies via `entitiesOf(..., "patient")`. replication.divergences() itself doesn't
// filter by kind, so this is the only place that keeps one off a clinician's screen.
const NON_CLINICAL_KINDS = new Set(["actor", "patientKey"]);

// A status divergence is already permanently resolved (see schema.ts) — never something to hand a human.
export function isActionableDivergence(d: Divergence): boolean {
  if (NON_CLINICAL_KINDS.has(d.entity.kind)) return false;
  return !(d.kind === "value" && d.field === "status");
}

const Ctx = createContext<SyncState | undefined>(undefined);

const NETWORK_FAILURE_COPY =
  "Sem conexão agora. O que você registrou está guardado aqui e vai na próxima tentativa.";
const UNAUTHORIZED_COPY =
  "Este aparelho não está mais liberado para sincronizar. Fale com quem cuida do OncoLight na equipe.";
const SERVER_ERROR_COPY =
  "Algo deu errado no envio. Nada se perdeu, e a próxima tentativa envia tudo de novo.";
const GENERIC_FAILURE_COPY =
  "A sincronização não terminou desta vez. O que você registrou continua guardado aqui.";
const NOT_REGISTERED_ERASURE_COPY =
  "Este aparelho ainda não envia registros, então não dá para apagar nos outros aparelhos. " +
  "Nada foi apagado.";

/** Unwraps the PullInterruptedError a failed drain arrives in. */
function reasonFor(err: unknown): unknown {
  return err instanceof PullInterruptedError ? err.cause : err;
}

/**
 * The one failure that is not worth another attempt, and the only one this app
 * acts on by itself. An unknown token is not this: a device cleared on a 401
 * would lose what it had not sent the day the mediador's database was replaced.
 */
function isRevocation(err: unknown): boolean {
  return reasonFor(err) instanceof RevokedError;
}

function copyForFailure(err: unknown): string {
  // Classifies by the underlying cause, not the PullInterruptedError wrapper.
  const failure = reasonFor(err);
  const raw = failure instanceof Error ? failure.message : String(failure);
  console.error("sync-context: sync attempt failed —", raw);

  const status = Number(/status (\d+)/.exec(raw)?.[1]);
  if (status === 401 || status === 403) return UNAUTHORIZED_COPY;
  if (status >= 500) return SERVER_ERROR_COPY;
  if (failure instanceof TypeError) return NETWORK_FAILURE_COPY;
  return GENERIC_FAILURE_COPY;
}

// Composition root for src/storage/, alongside engine-context.tsx.
// Syncs on mount, focus, visibilitychange, online, and a 5-minute timer; online reflects interface state, not reachability.
export function SyncProvider({
  vault,
  onRevoked,
  children,
}: {
  readonly vault: Vault;
  /**
   * The mediador has withdrawn this device. Reported rather than acted on here:
   * what follows is the end of the session, which belongs to the app above.
   */
  readonly onRevoked: () => void;
  readonly children: ReactNode;
}) {
  const replication = useReplication();
  const record = useRecord();
  const token = vault.mediadorToken;

  // Skips building the exchange without a token, to avoid a 401 loop.
  const composed = useMemo(() => {
    if (!token) return undefined;
    const cursors = dexieCursorStore();
    const crypto = cryptoDeps(replication, vault.workspaceKey, vault.epoch);
    const deps: ExchangeDeps = {
      replication,
      cursors,
      token,
      // A device that joined by code keeps talking to the mediador it joined at,
      // not whatever this build happens to be configured with.
      baseUrl: vault.mediadorUrl ?? mediadorBaseUrl(),
      seal: crypto.seal,
      open: crypto.open,
    };
    const baseUrl = deps.baseUrl;
    return {
      exchange: createExchange(deps),
      // Photographs move beside the log, on the same credentials, after it.
      photos: createPhotoSync({ record, token, baseUrl }),
      cursors,
      dispose: crypto.dispose,
    };
  }, [replication, record, token, vault.workspaceKey, vault.epoch, vault.mediadorUrl]);

  useEffect(() => composed?.dispose, [composed]);

  // Starts at EMPTY_VV so pendingToPublish over-counts rather than risking a false "everything sent".
  const [lastPublishedVV, setLastPublishedVV] = useState<VersionVector>(EMPTY_VV);

  useEffect(() => {
    if (!composed) {
      setLastPublishedVV(EMPTY_VV);
      return;
    }
    let alive = true;
    composed.cursors.read().then((cursor) => {
      if (alive) setLastPublishedVV(cursor.lastPublishedVV);
    });
    return () => {
      alive = false;
    };
  }, [composed]);

  // Bumped on every commit/import, since divergences() scans the whole log and is memoized on this counter.
  const [logVersion, bumpLogVersion] = useReducer((n: number) => n + 1, 0);
  useEffect(() => replication.subscribe(bumpLogVersion), [replication]);

  const pendingToPublish = replication.export(lastPublishedVV).length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: logVersion invalidates the memo; not read directly.
  const divergences = useMemo(() => replication.divergences(), [replication, logVersion]);

  const [photos, setPhotos] = useState<PhotoSyncResult | null>(null);
  const [gaps, setGaps] = useState<Readonly<Record<string, number>> | null>(null);
  const [unreadable, setUnreadable] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  // Guards against overlapping cycles — focus and the timer can fire in the same tick.
  const inFlight = useRef(false);
  // Queues one rerun if a trigger arrives mid-cycle, instead of dropping it.
  const rerunRequested = useRef(false);
  const mounted = useRef(true);

  // biome-ignore lint/correctness/useExhaustiveDependencies: resets state on a new vault; composed is the trigger, not read.
  useEffect(() => {
    setGaps(null);
    setLastError(null);
    setUnreadable(0);
    setPhotos(null);
  }, [composed]);

  const syncNow = useCallback(async () => {
    if (!composed) return;
    if (inFlight.current) {
      rerunRequested.current = true;
      return;
    }
    inFlight.current = true;
    setSyncing(true);
    let sawError: string | null = null;
    let pulled: PullResult | undefined;
    // Kept separately from pulled: a partial drain already persisted cursor advances, so skipped rows must survive even if pulled is undefined.
    let skippedRows = 0;
    // The cursor read can also reject (Dexie version-change races, private-browsing IndexedDB failures).
    let cursor: { readonly lastPublishedVV: VersionVector; readonly lastMark: number } | undefined;
    let revoked = false;
    try {
      await composed.exchange.publish();
    } catch (err) {
      revoked = isRevocation(err);
      if (!revoked) sawError = copyForFailure(err);
    }
    if (!revoked) {
      try {
        pulled = await composed.exchange.requestSince();
        skippedRows = pulled.unreadable;
      } catch (err) {
        if (err instanceof PullInterruptedError) skippedRows = err.partial.unreadable;
        revoked = isRevocation(err);
        if (!revoked) sawError = sawError ?? copyForFailure(err);
      }
    }
    try {
      cursor = await composed.cursors.read();
    } catch (err) {
      sawError = sawError ?? copyForFailure(err);
    }
    // After the record, and never in its way: a photograph is worth a megabyte
    // of a hospital connection, and what was written down is worth more.
    let moved: PhotoSyncResult | undefined;
    if (!revoked) {
      try {
        moved = await composed.photos.run();
      } catch (err) {
        console.error("sync-context: the photograph pass failed —", err);
      }
    }
    inFlight.current = false;
    const shouldRerun = rerunRequested.current;
    rerunRequested.current = false;
    if (!mounted.current) return;
    // Nothing further is worth reporting: this device is about to be cleared.
    if (revoked) {
      setSyncing(false);
      onRevoked();
      return;
    }
    if (cursor) setLastPublishedVV(cursor.lastPublishedVV);
    if (moved) setPhotos(moved);
    // Only set on a completed pull; collapsing to {} on failure would read as "checked".
    if (pulled) setGaps(pulled.gaps);
    // Accumulates — a skipped row can't be recovered by a later clean pull.
    if (skippedRows > 0) setUnreadable((n) => n + skippedRows);
    setLastError(sawError);
    setSyncing(false);
    if (shouldRerun) void syncNow();
  }, [composed, onRevoked]);

  const erase = useCallback(
    async (opIds: readonly OpId[]): Promise<EraseOutcome> => {
      if (!composed) return { ok: false, error: NOT_REGISTERED_ERASURE_COPY };
      // The photographs these operations named. A sealed blob tells the
      // mediador nothing about what named it, so the device that knows says so.
      const erasing = new Set<string>(opIds);
      const blobNames = replication
        .export({})
        .filter((op) => op.type === "event" && erasing.has(op.id) && op.entity.kind === "photo")
        .map((op) => ("payload" in op ? op.payload : {}) as { contentHash?: unknown })
        .map((payload) => payload.contentHash)
        .filter((name): name is string => typeof name === "string" && name !== "");
      try {
        // The mediador goes first: it is what keeps these operations from
        // reaching another device at all. Dropping them here before it agreed
        // would leave them replicating from everywhere else.
        await composed.exchange.erase(opIds, blobNames);
      } catch (err) {
        if (isRevocation(err)) onRevoked();
        return { ok: false, error: copyForFailure(err) };
      }
      // The tombstone drain would reach these anyway on a later sync; doing it
      // now is what makes the screen reflect the erasure immediately.
      await replication.remove(opIds);
      // Last, and never before the mediador agreed: these bytes exist nowhere
      // else once this device drops them.
      await deleteBlobs(blobNames);
      return { ok: true };
    },
    [composed, replication, onRevoked],
  );

  const fetchPhoto = useCallback(
    async (name: string) => (composed ? composed.photos.pull(name) : false),
    [composed],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!composed) return;
    void syncNow();
    // visibilitychange fires reliably on an installed PWA resuming from background; focus alone can miss it.
    let lastWokenAt = 0;
    function wake() {
      const now = Date.now();
      if (now - lastWokenAt < 1000) return;
      lastWokenAt = now;
      void syncNow();
    }
    const onFocus = () => wake();
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") wake();
    };
    const onOnline = () => void syncNow();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", onOnline);
    const timer = window.setInterval(() => void syncNow(), SYNC_INTERVAL_MS);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", onOnline);
      window.clearInterval(timer);
    };
  }, [composed, syncNow]);

  const state = useMemo<SyncState>(() => {
    if (!composed) return { status: "not-registered", pendingToPublish };
    return {
      status: "ready",
      pendingToPublish,
      divergences,
      gaps,
      unreadable,
      syncing,
      lastError,
      photos,
      fetchPhoto,
      syncNow,
      erase,
    };
  }, [
    composed,
    pendingToPublish,
    divergences,
    gaps,
    unreadable,
    syncing,
    lastError,
    photos,
    fetchPhoto,
    syncNow,
    erase,
  ]);

  return <Ctx.Provider value={state}>{children}</Ctx.Provider>;
}

/**
 * The photograph fetcher, or undefined where there is no provider — a screen
 * rendered in a test, or before a device has registered. The thumbnail then
 * shows what it holds, which is what it did before fetching existed.
 */
export function usePhotoFetch(): ((name: string) => Promise<boolean>) | undefined {
  const s = useContext(Ctx);
  return s?.status === "ready" ? s.fetchPhoto : undefined;
}

export function useSyncState(): SyncState {
  const s = useContext(Ctx);
  if (!s) throw new Error("useSyncState must be used within SyncProvider");
  return s;
}

// Injects a precomputed SyncState directly, skipping composition — mirrors EngineTestProvider.
export function SyncTestProvider({
  state,
  children,
}: {
  readonly state: SyncState;
  readonly children: ReactNode;
}) {
  return <Ctx.Provider value={state}>{children}</Ctx.Provider>;
}
