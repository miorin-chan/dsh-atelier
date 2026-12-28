/** One immutable, JSON-serializable reading position per scope. Layout stays with its surface. */
export function createReadingStore<T>(prefix: string, parse?: (value: unknown) => T | undefined) {
  const memory = new Map<string, T>()
  const key = (id: string) => `${prefix}:${id}`
  function get(id: string): T | undefined {
    if (memory.has(id)) return memory.get(id)
    try {
      const raw = sessionStorage.getItem(key(id))
      if (raw === null) return undefined
      const value: unknown = JSON.parse(raw)
      return parse ? parse(value) : value as T
    } catch { return undefined }
  }
  function set(id: string, value: T) {
    memory.set(id, value)
    try { sessionStorage.setItem(key(id), JSON.stringify(value)) } catch { /* Storage is optional. */ }
  }
  function drop(id: string) {
    memory.delete(id)
    try { sessionStorage.removeItem(key(id)) } catch { /* Storage is optional. */ }
  }
  return {
    get, set, drop,
    handoff(from: string, to: string) {
      const value = get(from)
      if (value !== undefined) set(to, value)
      else drop(to)
    },
    dispose: () => memory.clear(),
  }
}
