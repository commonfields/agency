import { useCallback, useEffect, useRef, useState } from "react"

type State<T> = { data: T | null; error: unknown; loading: boolean }

// Lightweight stale-while-revalidate cache + in-flight request deduplication
// so switching between Home, Inbox, Campaigns, Report and Channels is instant
// (matching the desktop app's warm in-memory state) while refreshing in the background.
const CACHE = new Map<string, { data: unknown; at: number }>()
const INFLIGHT = new Map<string, Promise<unknown>>()
const MAX_CACHE_ENTRIES = 120

export function clearApiCache(prefix?: string) {
  if (!prefix) {
    CACHE.clear()
    return
  }
  for (const key of CACHE.keys()) {
    if (key.startsWith(prefix)) CACHE.delete(key)
  }
}

function readCached<T>(key: string | null): T | null {
  if (key === null) return null
  const hit = CACHE.get(key)
  return hit ? (hit.data as T) : null
}

function writeCached(key: string, data: unknown) {
  if (CACHE.size >= MAX_CACHE_ENTRIES && !CACHE.has(key)) {
    const oldest = CACHE.keys().next().value
    if (oldest !== undefined) CACHE.delete(oldest)
  }
  CACHE.set(key, { data, at: Date.now() })
}

export function useApi<T>(key: string | null, fetcher: () => Promise<T>, options?: { pollMs?: number | null }) {
  const [state, setState] = useState<State<T>>(() => {
    const cached = readCached<T>(key)
    return { data: cached, error: null, loading: key !== null && cached === null }
  })
  const fetcherRef = useRef(fetcher)
  fetcherRef.current = fetcher
  const keyRef = useRef(key)
  keyRef.current = key

  const load = useCallback(async (force: boolean) => {
    const requested = keyRef.current
    if (requested === null) return
    try {
      let pending = !force ? (INFLIGHT.get(requested) as Promise<T> | undefined) : undefined
      if (!pending) {
        pending = fetcherRef.current()
        INFLIGHT.set(requested, pending)
        void pending.finally(() => {
          if (INFLIGHT.get(requested) === pending) INFLIGHT.delete(requested)
        })
      }
      const data = await pending
      writeCached(requested, data)
      if (keyRef.current === requested) setState({ data, error: null, loading: false })
    } catch (error) {
      if (keyRef.current === requested) setState((s) => ({ data: s.data, error, loading: false }))
    }
  }, [])

  const reload = useCallback(() => load(true), [load])

  useEffect(() => {
    if (key === null) return
    const cached = readCached<T>(key)
    setState({ data: cached, error: null, loading: cached === null })
    void load(false)
  }, [key, load])

  const pollMs = options?.pollMs ?? null
  useEffect(() => {
    if (key === null || !pollMs) return
    const t = setInterval(() => void load(true), pollMs)
    return () => clearInterval(t)
  }, [key, pollMs, load])

  return { ...state, reload }
}
