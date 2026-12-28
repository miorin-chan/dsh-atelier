/** In-memory data only. Visibility, event sources and refresh policy belong to the caller. */
export interface WorkspaceStoreOptions<T> {
  create(key: string): T
  maxWorkspaces?: number
}

type Hint = string | null | undefined
type Reader<R> = (signal: AbortSignal) => Promise<R>

interface Flight {
  controller: AbortController
  promise: Promise<unknown>
  readers: number
}

/** One store per plugin. A key identifies a directory *and* the effective data range. */
export function createWorkspaceStore<T>({ create, maxWorkspaces = 10 }: WorkspaceStoreOptions<T>) {
  if (!Number.isSafeInteger(maxWorkspaces) || maxWorkspaces < 1) throw new RangeError('Invalid workspace capacity')
  const entries = new Map<string, T>()
  const scopes = new Map<string, string>()
  const aliases = new Map<string, string>()
  const pending = new Map<string, Map<string, Flight>>()
  let closed = false

  function remember(index: Map<string, string>, name: string, key: string) {
    index.delete(name)
    index.set(name, key)
    if (index.size > 128) index.delete(index.keys().next().value!)
  }
  function identify(scope: string, hint: Hint) {
    return hint ? aliases.get(hint) ?? hint : scopes.get(scope) ?? `\0${scope}`
  }
  function cancel(key: string) {
    const requests = pending.get(key)
    pending.delete(key)
    requests?.forEach(flight => flight.controller.abort())
  }
  function remove(key: string, replacement?: string) {
    entries.delete(key)
    for (const index of [aliases, scopes]) {
      for (const [name, target] of index) {
        if (target !== key) continue
        if (replacement === undefined) index.delete(name)
        else index.set(name, replacement)
      }
    }
    cancel(key)
  }
  function touch(key: string, entry: T) {
    entries.delete(key)
    entries.set(key, entry)
    if (entries.size > maxWorkspaces) remove(entries.keys().next().value!)
    return entry
  }
  function bind(scope: string, hint: Hint, key: string): T {
    if (closed) throw new DOMException('Workspace store disposed', 'AbortError')
    const entry = entries.get(key) ?? create(key)
    if (scope) remember(scopes, scope, key)
    if (hint && hint !== key) remember(aliases, hint, key)
    else aliases.delete(key)
    return touch(key, entry)
  }
  function resolve(scope: string, hint?: Hint): T | null {
    const key = identify(scope, hint)
    const entry = entries.get(key)
    if (entry === undefined) return null
    if (scope) remember(scopes, scope, key)
    return touch(key, entry)
  }

  /** Coalesce equivalent reads only. Each observer owns its own cancellation signal. */
  async function request<R>(scope: string, hint: Hint, resource: string, read: Reader<R>, signal?: AbortSignal): Promise<R> {
    if (closed || signal?.aborted) throw new DOMException('Read cancelled', 'AbortError')
    const key = identify(scope, hint)
    const requests = pending.get(key) ?? new Map<string, Flight>()
    let flight = requests.get(resource)
    if (!flight) {
      const controller = new AbortController()
      const promise = Promise.resolve().then(() => {
        controller.signal.throwIfAborted()
        return read(controller.signal)
      }).finally(() => {
        if (requests.get(resource)?.controller !== controller) return
        requests.delete(resource)
        if (!requests.size && pending.get(key) === requests) pending.delete(key)
      })
      flight = { controller, promise, readers: 0 }
      requests.set(resource, flight)
      pending.set(key, requests)
    }
    const current = flight
    current.readers++
    let cancelReader: (() => void) | undefined
    const result = signal === undefined ? current.promise : Promise.race([
      current.promise,
      new Promise<never>((_, reject) => {
        cancelReader = () => {
          if (--current.readers === 0 && requests.get(resource) === current) {
            requests.delete(resource)
            if (!requests.size && pending.get(key) === requests) pending.delete(key)
            current.controller.abort()
          }
          reject(signal.reason)
        }
        signal.addEventListener('abort', cancelReader, { once: true })
      }),
    ])
    try {
      // One resource name always denotes the same result type within this store.
      return await result as R
    } finally {
      if (cancelReader) signal?.removeEventListener('abort', cancelReader)
      current.controller.signal.throwIfAborted()
      signal?.throwIfAborted()
    }
  }
  return {
    bind, resolve, request,
    /** Move all observers of a provisional key, leaving scopes that already moved alone. */
    confirm(key: string, hint: Hint, canonical: string) {
      if (key !== canonical) remove(key, canonical)
      return bind('', hint, canonical)
    },
    forEach(run: (entry: T) => void) { entries.forEach(run) },
    cancel(scope: string, hint?: Hint) { cancel(identify(scope, hint)) },
    drop(scope: string, hint?: Hint) { remove(identify(scope, hint)) },
    dispose() {
      closed = true
      for (const key of pending.keys()) cancel(key)
      entries.clear()
      scopes.clear()
      aliases.clear()
    },
  }
}

export interface Snapshot<T> {
  readonly data: T | undefined
  readonly loading: boolean
  readonly error: unknown | null
  readonly invalidated: boolean
}

interface SnapshotEntry<T> {
  key: string
  snapshot: Snapshot<T>
  settledAt: number
  sequence: number
}

export interface SnapshotCache<T> {
  get(scope: string, hint?: Hint): Snapshot<T>
  subscribe(listener: () => void): () => void
  read(scope: string, hint: Hint, load: Reader<{ key: string; data: T }>, options?: {
    force?: boolean
    activityAt?: number | null
  }): Promise<void>
  invalidate(scope: string, hint?: Hint): void
  invalidateAll(): void
  /** Force a read at the next activation without waking any mounted readers. */
  markAllStale(): void
  drop(scope: string, hint?: Hint): void
  dispose(): void
}

/** Freshness limits repeat reads. Expiration never removes a successfully loaded value. */
export function createSnapshotCache<T>({ freshMs, maxWorkspaces = 10, now = Date.now }: {
  freshMs: number
  maxWorkspaces?: number
  now?: () => number
}): SnapshotCache<T> {
  const empty: Snapshot<T> = { data: undefined, loading: false, error: null, invalidated: false }
  const store = createWorkspaceStore<SnapshotEntry<T>>({
    maxWorkspaces,
    create: key => ({ key, snapshot: empty, settledAt: 0, sequence: 0 }),
  })
  const listeners = new Set<() => void>()
  let sequence = 0
  let staleThrough = 0
  let closed = false
  const notify = () => listeners.forEach(run => run())
  function invalidate(entry: SnapshotEntry<T>) {
    entry.sequence = ++sequence
    store.cancel('', entry.key)
    entry.snapshot = { ...entry.snapshot, loading: false, invalidated: true }
  }
  return {
    subscribe(listener) {
      if (!closed) listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    get(scope, hint) { return store.resolve(scope, hint)?.snapshot ?? empty },
    async read(scope, hint, load, options) {
      if (closed) return
      const entry = store.resolve(scope, hint) ?? store.bind(scope, hint, hint || `\0${scope}`)
      const { data, invalidated, error } = entry.snapshot
      if (!options?.force && !invalidated && data !== undefined && error === null && entry.sequence > staleThrough
        && now() - entry.settledAt < freshMs && (options?.activityAt ?? 0) <= entry.settledAt) return
      const id = entry.snapshot.loading ? entry.sequence : ++sequence
      entry.sequence = id
      const pending = store.request(scope, hint, 'snapshot', load)
      if (!entry.snapshot.loading) {
        entry.snapshot = { ...empty, data, loading: true }
        notify()
      }
      try {
        const result = await pending
        if (closed || entry.sequence !== id || !entry.snapshot.loading) return
        entry.snapshot = { ...empty, data }
        const target = store.confirm(entry.key, hint, result.key)
        // Two independently resolved scopes may have converged on one directory.
        if (target.sequence <= id) {
          target.sequence = id
          target.settledAt = now()
          target.snapshot = { ...empty, data: result.data }
        }
      } catch (reason) {
        if (closed || entry.sequence !== id || !entry.snapshot.loading) return
        entry.snapshot = { ...empty, data, error: reason ?? new Error('Read failed') }
      }
      notify()
    },
    invalidate(scope, hint) {
      const entry = store.resolve(scope, hint)
      if (entry) { invalidate(entry); notify() }
    },
    invalidateAll() { store.forEach(invalidate); notify() },
    markAllStale() { staleThrough = sequence },
    drop(scope, hint) { store.drop(scope, hint); notify() },
    dispose() { closed = true; listeners.clear(); store.dispose() },
  }
}
