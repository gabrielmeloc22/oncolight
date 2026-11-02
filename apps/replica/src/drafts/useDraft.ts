import { useEffect, useRef, useState } from "react";
import { discardDraft, readDraft, writeDraft } from "./store.js";

const AUTOSAVE_DELAY_MS = 500;

type Pending<T> = { key: string; value: T };

export type Draft<T> = {
  readonly value: T;
  readonly set: (next: T) => void;
  readonly discard: () => Promise<void>;
  readonly restored: boolean;
};

// Writes are debounced and flushed on unmount or key change, targeting the key captured at write time.
// touched blocks a slow mount read from overwriting text already typed; it resets whenever key changes.
export function useDraft<T>(key: string, initial: T): Draft<T> {
  const [value, setValue] = useState<T>(initial);
  const [restored, setRestored] = useState(false);
  const touched = useRef(false);
  const pending = useRef<Pending<T>>();
  const timer = useRef<ReturnType<typeof setTimeout>>();

  // Resets synchronously during render so the outgoing value never paints under the new key.
  const prevKey = useRef(key);
  if (prevKey.current !== key) {
    prevKey.current = key;
    touched.current = false;
    setValue(initial);
    setRestored(false);
  }

  useEffect(() => {
    let alive = true;
    readDraft<T>(key).then((stored) => {
      if (alive && stored !== undefined && !touched.current) {
        setValue(stored);
        setRestored(true);
      }
    });
    return () => {
      alive = false;
      // Flushes a pending write instead of dropping it — losing the last debounce window is what a draft exists to prevent.
      if (timer.current !== undefined) {
        clearTimeout(timer.current);
        timer.current = undefined;
      }
      if (pending.current) {
        void writeDraft(pending.current.key, pending.current.value);
        pending.current = undefined;
      }
    };
  }, [key]);

  function set(next: T): void {
    touched.current = true;
    setValue(next);
    pending.current = { key, value: next };
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      const toWrite = pending.current;
      pending.current = undefined;
      if (toWrite) void writeDraft(toWrite.key, toWrite.value);
    }, AUTOSAVE_DELAY_MS);
  }

  async function discard(): Promise<void> {
    touched.current = true;
    if (timer.current !== undefined) {
      clearTimeout(timer.current);
      timer.current = undefined;
    }
    pending.current = undefined;
    await discardDraft(key);
    setValue(initial);
    setRestored(false);
  }

  return { value, set, discard, restored };
}
