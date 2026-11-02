import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Mocked so the test controls exactly when the mount read resolves,
// instead of racing against real IndexedDB timing.
const store = vi.hoisted(() => ({
  readDraft: vi.fn(),
  writeDraft: vi.fn(async () => {}),
  discardDraft: vi.fn(async () => {}),
}));
vi.mock("./store.js", () => store);

const { useDraft } = await import("./useDraft.js");

type Form = { text: string };

beforeEach(() => {
  vi.clearAllMocks();
  store.writeDraft.mockImplementation(async () => {});
  store.discardDraft.mockImplementation(async () => {});
});

describe("useDraft", () => {
  it("the mount read does not clobber a value the user already typed", async () => {
    let resolveRead!: (value: Form | undefined) => void;
    store.readDraft.mockReturnValue(
      new Promise<Form | undefined>((resolve) => {
        resolveRead = resolve;
      }),
    );

    const { result } = renderHook(() => useDraft<Form>("key-race", { text: "" }));

    act(() => {
      result.current.set({ text: "typed by user" });
    });

    await act(async () => {
      resolveRead({ text: "stale stored value" });
      await Promise.resolve();
    });

    expect(result.current.value).toEqual({ text: "typed by user" });
  });

  it("without prior typing, the mount read populates the value once it resolves", async () => {
    store.readDraft.mockResolvedValue({ text: "stored value" });

    const { result } = renderHook(() => useDraft<Form>("key-load", { text: "" }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.value).toEqual({ text: "stored value" });
  });

  it("when there is nothing stored, the initial value is kept", async () => {
    store.readDraft.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDraft<Form>("key-empty", { text: "" }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.value).toEqual({ text: "" });
  });

  it("debounces the write: it does not save on every call, only after the delay", async () => {
    vi.useFakeTimers();
    store.readDraft.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDraft<Form>("key-debounce", { text: "" }));
    act(() => {
      result.current.set({ text: "a" });
      result.current.set({ text: "ab" });
      result.current.set({ text: "abc" });
    });

    expect(store.writeDraft).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(500);
    });

    expect(store.writeDraft).toHaveBeenCalledTimes(1);
    expect(store.writeDraft).toHaveBeenCalledWith("key-debounce", { text: "abc" });
    vi.useRealTimers();
  });

  it("flushes a pending debounced write on unmount instead of dropping it", () => {
    vi.useFakeTimers();
    store.readDraft.mockResolvedValue(undefined);

    const { result, unmount } = renderHook(() => useDraft<Form>("key-unmount", { text: "" }));
    act(() => {
      result.current.set({ text: "last-minute typing" });
    });

    unmount();

    expect(store.writeDraft).toHaveBeenCalledWith("key-unmount", { text: "last-minute typing" });
    vi.useRealTimers();
  });

  it("discard clears the stored draft", async () => {
    store.readDraft.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDraft<Form>("key-discard", { text: "" }));
    await result.current.discard();

    expect(store.discardDraft).toHaveBeenCalledWith("key-discard");
  });

  it("a key change resets state: the new key's stored draft loads, and the old key's pending write lands under the old key", async () => {
    store.readDraft.mockImplementation(async (key: string) =>
      key === "key-b" ? { text: "stored for b" } : undefined,
    );

    const { result, rerender } = renderHook(({ key }) => useDraft<Form>(key, { text: "" }), {
      initialProps: { key: "key-a" },
    });

    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      result.current.set({ text: "typed for a" });
    });

    rerender({ key: "key-b" });

    expect(store.writeDraft).toHaveBeenCalledWith("key-a", { text: "typed for a" });
    expect(store.writeDraft).not.toHaveBeenCalledWith("key-b", expect.anything());

    // key-b's own draft loads — a touched flag left true from key-a would suppress this.
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.value).toEqual({ text: "stored for b" });
  });
});

describe("useDraft, reporting a restored draft", () => {
  it("says nothing was restored when there is no stored draft", async () => {
    store.readDraft.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDraft<Form>("k-fresh", { text: "" }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.restored).toBe(false);
    expect(result.current.value).toEqual({ text: "" });
  });

  it("reports a restored draft, and keeps saying so while it is edited", async () => {
    store.readDraft.mockResolvedValue({ text: "stored value" });

    const { result } = renderHook(() => useDraft<Form>("k-restored", { text: "" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.restored).toBe(true);

    // Typing does not make the work saved, so the notice must not vanish.
    act(() => {
      result.current.set({ text: "stored value, edited" });
    });
    expect(result.current.restored).toBe(true);
  });

  it("returns to the initial value when the draft is discarded", async () => {
    store.readDraft.mockResolvedValue({ text: "stored value" });

    const { result } = renderHook(() => useDraft<Form>("k-discard", { text: "" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.value).toEqual({ text: "stored value" });

    await act(async () => {
      await result.current.discard();
    });

    expect(result.current.value).toEqual({ text: "" });
    expect(result.current.restored).toBe(false);
    expect(store.discardDraft).toHaveBeenCalledWith("k-discard");
  });
});
