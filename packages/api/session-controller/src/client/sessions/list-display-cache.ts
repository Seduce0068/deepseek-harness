/** Display-only session list hint. Never mutates authoritative state. */

const KEY = 'dsh:session-list-display:v1'
const TTL_MS = 6 * 60 * 60 * 1000

/** Fields required to paint a list row without opening a session. */
export interface DisplayRow {
  readonly sessionId: string
  readonly title?: string
  readonly cwd?: string
  readonly updatedAt: number
  readonly running: boolean
  readonly blank: boolean
  readonly parentSessionId?: string
  readonly origin?: 'subagent' | 'side'
  readonly formatStatus?: 'current' | 'migration-required'
}

interface Envelope {
  readonly savedAt: number
  readonly rows: readonly DisplayRow[]
}

/**
 * Read a fresh display hint; any failure yields no hint.
 * @returns the cached rows while they are within TTL, otherwise undefined.
 */
export function readDisplayHint(): readonly DisplayRow[] | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined
    const raw = localStorage.getItem(KEY)
    if (raw === null) return undefined
    const parsed = JSON.parse(raw) as Envelope
    if (!Number.isSafeInteger(parsed.savedAt) || Date.now() - parsed.savedAt > TTL_MS) {
      localStorage.removeItem(KEY)
      return undefined
    }
    if (!Array.isArray(parsed.rows)) return undefined
    return parsed.rows as readonly DisplayRow[]
  } catch {
    return undefined
  }
}

/**
 * Save a display hint; failures are ignored (best effort).
 * @param rows - Display rows to cache for the next cold start.
 */
export function writeDisplayHint(rows: readonly DisplayRow[]): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(KEY, JSON.stringify({ savedAt: Date.now(), rows }))
  } catch {
    /* storage full or blocked — the next host response is authoritative */
  }
}
