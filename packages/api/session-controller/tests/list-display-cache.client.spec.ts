/** Display-only list hint must not mutate authoritative state. */
import { describe, expect, it, vi } from 'vitest'
import { readDisplayHint, writeDisplayHint } from '../src/client/sessions/list-display-cache.ts'

describe('display-only list hint', () => {
  it('round-trips a fresh hint and drops an expired one', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
      removeItem: (k: string) => { store.delete(k) },
    })
    writeDisplayHint([{ sessionId: 's1', updatedAt: 1, running: false, blank: false }])
    expect(readDisplayHint()?.length).toBe(1)
    vi.useFakeTimers(); vi.setSystemTime(Date.now() + 7 * 3600_000)
    expect(readDisplayHint()).toBeUndefined()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
})
