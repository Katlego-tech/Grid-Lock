import { useSyncExternalStore } from "react";

// The 1024 px breakpoint of docs/design/responder-console.md section 6.2, read in JS so the
// layout's structure (not just its styling) can change with the viewport.
const DESK_QUERY = "(min-width: 1024px)";

function query(): MediaQueryList | null {
  return typeof window.matchMedia === "function" ? window.matchMedia(DESK_QUERY) : null;
}

function subscribe(onChange: () => void): () => void {
  const list = query();
  if (list === null) return () => undefined;
  list.addEventListener("change", onChange);
  return () => list.removeEventListener("change", onChange);
}

// With no way to ask (no matchMedia), the console is the desk layout.
function getSnapshot(): boolean {
  return query()?.matches ?? true;
}

/** True at 1024 px and wider; follows the viewport as it changes. */
export function useIsDesk(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, () => true);
}
