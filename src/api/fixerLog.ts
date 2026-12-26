export type FixerLogEntry = {
  id: number
  requestedAt: number
  provider: 'Frankfurter' | 'Fixer.io'
  date: string
  base: string
  currencies: readonly string[]
  status: number | 'pending' | 'network-error' | 'unknown'
  providerErrorCode?: number
}

const STORAGE_KEY = 'cover-pwa.fixer-log.v1'
const MAX_ENTRIES = 10

/** Restore only known, non-sensitive fields; requests cannot remain pending after a reload. */
function loadEntries(): FixerLogEntry[] {
  try {
    if (typeof window === 'undefined') return []
    const stored: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]')
    if (!Array.isArray(stored)) return []
    const ids = new Set<number>()
    const restored: FixerLogEntry[] = []
    for (const value of stored) {
      if (!value || typeof value !== 'object') continue
      const { id, requestedAt, provider, date, base, currencies, status, providerErrorCode } = value
      if (!Number.isSafeInteger(id) || id <= 0 || ids.has(id) ||
        !Number.isSafeInteger(requestedAt) || requestedAt < 0 || requestedAt > 8640000000000000 ||
        typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        typeof base !== 'string' || !/^[A-Z]{3}$/.test(base) ||
        !Array.isArray(currencies) || !currencies.every((code: unknown) => typeof code === 'string' && /^[A-Z]{3}$/.test(code)) ||
        !(Number.isInteger(status) && status >= 100 && status <= 599) &&
          status !== 'pending' && status !== 'network-error' && status !== 'unknown') continue
      const entry: FixerLogEntry = {
        id, requestedAt,
        provider: provider === 'Frankfurter' || provider === 'Fixer.io' ? provider : 'Fixer.io',
        date, base, currencies: [...currencies],
        status: status === 'pending' ? 'unknown' : status,
      }
      if (Number.isSafeInteger(providerErrorCode) && providerErrorCode >= 0) entry.providerErrorCode = providerErrorCode
      ids.add(id)
      restored.push(entry)
      if (restored.length === MAX_ENTRIES) break
    }
    return restored
  } catch {
    return []
  }
}

let entries: readonly FixerLogEntry[] = loadEntries()
let nextId = Math.max(0, ...entries.map((entry) => entry.id)) + 1
const listeners = new Set<() => void>()

function notify(): void {
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
  } catch {
    // Private mode, disabled storage or quota errors: keep the current in-memory log.
  }
  listeners.forEach((listener) => listener())
}

/** The current device keeps at most the last ten requests; keys and URLs are never stored. */
export function getFixerLog(): readonly FixerLogEntry[] {
  return entries
}

export function subscribeFixerLog(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function startFixerLog(provider: FixerLogEntry['provider'], date: string, base: string, currencies: readonly string[]): number {
  const id = nextId++
  entries = [{ id, requestedAt: Date.now(), provider, date, base, currencies: [...currencies], status: 'pending' as const }, ...entries].slice(0, MAX_ENTRIES)
  notify()
  return id
}

export function finishFixerLog(id: number, status: number | 'network-error'): void {
  if (!entries.some((entry) => entry.id === id)) return
  entries = entries.map((entry) => entry.id === id ? { ...entry, status } : entry)
  notify()
}

export function setFixerLogProviderError(id: number, code: number): void {
  if (!entries.some((entry) => entry.id === id)) return
  entries = entries.map((entry) => entry.id === id ? { ...entry, providerErrorCode: code } : entry)
  notify()
}

