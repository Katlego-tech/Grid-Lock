import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useIsDesk } from "./useIsDesk";

function stubMatchMedia(matches: boolean) {
  const listeners = new Set<() => void>();
  const list = {
    matches,
    addEventListener: vi.fn((_type: string, listener: () => void) => {
      listeners.add(listener);
    }),
    removeEventListener: vi.fn((_type: string, listener: () => void) => {
      listeners.delete(listener);
    }),
  };
  const matchMedia = vi.fn<(query: string) => MediaQueryList>(
    () => list as unknown as MediaQueryList,
  );
  vi.stubGlobal("matchMedia", matchMedia);
  return {
    list,
    matchMedia,
    change(next: boolean) {
      list.matches = next;
      act(() => listeners.forEach((listener) => listener()));
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useIsDesk", () => {
  it("is desk when the browser cannot say (no matchMedia)", () => {
    vi.stubGlobal("matchMedia", undefined);
    const { result } = renderHook(() => useIsDesk());
    expect(result.current).toBe(true);
  });

  it("asks about the 1024 px breakpoint and follows the answer", () => {
    const stub = stubMatchMedia(false);
    const { result } = renderHook(() => useIsDesk());
    expect(stub.matchMedia).toHaveBeenCalledWith("(min-width: 1024px)");
    expect(result.current).toBe(false);
  });

  it("re-renders when the viewport crosses the breakpoint, in both directions", () => {
    const stub = stubMatchMedia(true);
    const { result } = renderHook(() => useIsDesk());
    expect(result.current).toBe(true);
    stub.change(false);
    expect(result.current).toBe(false);
    stub.change(true);
    expect(result.current).toBe(true);
  });

  it("stops listening when the component goes away", () => {
    const stub = stubMatchMedia(true);
    const { unmount } = renderHook(() => useIsDesk());
    expect(stub.list.addEventListener).toHaveBeenCalledWith("change", expect.any(Function));
    unmount();
    expect(stub.list.removeEventListener).toHaveBeenCalledWith("change", expect.any(Function));
  });
});
