import { useCallback, useEffect, useState } from "react";
export type Resource<A> =
  | { kind: "loading" }
  | { kind: "ready"; value: A; refreshing: boolean; stale: string | null }
  | { kind: "error"; message: string };
export function messageOf(e: unknown) {
  return e instanceof Error
    ? e.message
    : "Could not reach OpenRecord. Check your connection and try again.";
}
/** Aborts when the account or screen changes and retains old data on refresh errors. */
export function useResource<A>(
  load: (signal: AbortSignal) => Promise<A>,
  interval = 0,
) {
  const [state, setState] = useState<Resource<A>>({ kind: "loading" });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = new AbortController();
    setState({ kind: "loading" });
    const refresh = async () => {
      if (!live) return;
      try {
        const value = await load(abort.signal);
        if (live)
          setState({ kind: "ready", value, refreshing: false, stale: null });
      } catch (e) {
        if (live)
          setState((previous) =>
            previous.kind === "ready"
              ? { ...previous, refreshing: false, stale: messageOf(e) }
              : { kind: "error", message: messageOf(e) },
          );
      }
      if (live && interval > 0)
        timer = setTimeout(() => {
          void refresh();
        }, interval);
    };
    void refresh();
    return () => {
      live = false;
      abort.abort();
      clearTimeout(timer);
    };
  }, [load, interval, revision]);
  return { state, refresh: useCallback(() => setRevision((r) => r + 1), []) };
}
