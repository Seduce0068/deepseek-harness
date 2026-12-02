import { describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {
  ISessions, SessionListState, SessionReference, SessionSummary,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { KeepAliveSessionViews } from '../src/client/conversation/residency.ts'

const sid = (id: string): SessionId => id as SessionId

function row(id: SessionId, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return { id, displayTitle: id, running: false, blank: false, updatedAt: 0, retainedBy: {}, ...overrides }
}

function bench(ids: readonly SessionId[], limit: number | 'absent' = 2) {
  const list = createSnapshotStore<SessionListState>({
    ids: [...ids], byId: Object.fromEntries(ids.map(id => [id, row(id)])), phase: 'ready', projectionsBySession: {},
  })
  const held = new Map<SessionId, number>()
  // The Session Controller publishes the list synchronously inside retain; the owner reconciles from it.
  let onRetain = (): void => {}
  const retain = vi.fn<ISessions['retain']>((target) => {
    const sessionId = sid(typeof target === 'string' ? target : target.childSessionId)
    held.set(sessionId, (held.get(sessionId) ?? 0) + 1)
    onRetain()
    let released = false
    const release = (): void => {
      if (released) return
      released = true
      held.set(sessionId, (held.get(sessionId) ?? 1) - 1)
    }
    const binding = { sessionId } as SessionReference['binding']
    return { sessionId, binding, ready: Promise.resolve(binding), release, [Symbol.dispose]: release }
  })
  const sessions: Pick<ISessions, 'list' | 'retain'> = { list, retain }
  const mainSession = createSnapshotStore<SessionId | undefined>(undefined)
  const limitStore = limit === 'absent' ? undefined : createSnapshotStore<number | undefined>(limit)
  const owner = new KeepAliveSessionViews(sessions, mainSession, limitStore)
  const stop = owner.start()
  const views = (): readonly SessionId[] => owner.views.getSnapshot()
  const retained = (): SessionId[] => [...held].filter(([, count]) => count > 0).map(([id]) => id)
  const show = (id: SessionId | undefined): void => { mainSession.set(id) }
  const drop = (id: SessionId): void => {
    const state = list.getSnapshot()
    const byId = Object.fromEntries(Object.entries(state.byId).filter(([existing]) => existing !== id))
    list.set({ ...state, ids: state.ids.filter(existing => existing !== id), byId })
  }
  const setOnRetain = (hook: () => void): void => { onRetain = hook }
  const setLimit = (value: number | undefined): void => { limitStore?.set(value) }
  return {
    owner, stop, list, retain, views, retained, show, drop, setOnRetain, setLimit, mainSession,
  }
}

describe('kept Conversation views', () => {
  it('mounts only the main-view body at the default limit and releases the previous one on a switch', () => {
    const b = bench([sid('a'), sid('b')], 1)
    b.show(sid('a'))
    expect(b.views()).toEqual([sid('a')])
    expect(b.retain).toHaveBeenCalledExactlyOnceWith(sid('a'), {
      source: 'keepAliveViews', facets: { conversation: true },
    })
    b.show(sid('b'))
    expect(b.views()).toEqual([sid('b')])
    expect(b.retained()).toEqual([sid('b')])
  })

  it('keeps the recently shown body mounted and hidden behind the main one', () => {
    const b = bench([sid('a'), sid('b')])
    b.show(sid('a'))
    b.show(sid('b'))
    // The previous Session is retained before its main-view reference is released.
    expect(b.views()).toEqual([sid('b'), sid('a')])
    expect(b.retained()).toEqual([sid('a'), sid('b')])
  })

  it('never evicts the main-view Session, even above the limit', () => {
    const b = bench([sid('a'), sid('b'), sid('c')], 2)
    b.show(sid('a'))
    b.show(sid('b'))
    b.show(sid('c'))
    expect(b.views()).toEqual([sid('c'), sid('b')])
    expect(b.retained()).toEqual([sid('b'), sid('c')])
  })

  it('releases only the tail when the limit shrinks', () => {
    const b = bench([sid('a'), sid('b'), sid('c')], 3)
    b.show(sid('a'))
    b.show(sid('b'))
    b.show(sid('c'))
    expect(b.retained()).toEqual([sid('a'), sid('b'), sid('c')])
    b.setLimit(2)
    expect(b.views()).toEqual([sid('c'), sid('b')])
    expect(b.retained()).toEqual([sid('b'), sid('c')])
    b.setLimit(1)
    expect(b.views()).toEqual([sid('c')])
    expect(b.retained()).toEqual([sid('c')])
  })

  it('prunes a Session the list no longer holds', () => {
    const b = bench([sid('a'), sid('b')])
    b.show(sid('a'))
    b.show(sid('b'))
    b.drop(sid('a'))
    expect(b.views()).toEqual([sid('b')])
    expect(b.retained()).toEqual([sid('b')])
  })

  it('releases every Session on dispose', () => {
    const b = bench([sid('a'), sid('b')], 3)
    b.show(sid('a'))
    b.show(sid('b'))
    expect(b.retained()).toHaveLength(2)
    b.stop()
    expect(b.views()).toEqual([])
    expect(b.retained()).toEqual([])
  })

  it('keeps one body when the Host sends no limit field', () => {
    const b = bench([sid('a'), sid('b')], 'absent')
    b.show(sid('a'))
    b.show(sid('b'))
    expect(b.views()).toEqual([sid('b')])
    expect(b.retained()).toEqual([sid('b')])
  })

  it('treats a missing limit value as one body and ignores a repeated main view', () => {
    const b = bench([sid('a'), sid('b')])
    b.show(sid('a'))
    b.show(sid('b'))
    expect(b.views()).toEqual([sid('b'), sid('a')])
    b.setLimit(undefined)
    expect(b.views()).toEqual([sid('b')])
    expect(b.retained()).toEqual([sid('b')])
    b.show(sid('b'))
    expect(b.views()).toEqual([sid('b')])
  })

  it('keeps rendering the main-view Session when its reference cannot be retained', () => {
    const b = bench([sid('a')])
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    b.retain.mockImplementationOnce(() => { throw new Error('retention refused') })
    b.show(sid('a'))
    expect(b.views()).toEqual([sid('a')])
    expect(b.retained()).toEqual([])
    expect(warn).toHaveBeenCalledWith('keep-alive Conversation view retention failed:', expect.any(Error))
    warn.mockRestore()
  })

  it('reconciles a Session list published synchronously by retain', () => {
    const b = bench([sid('a'), sid('b')], 2)
    b.setOnRetain(() => {
      const state = b.list.getSnapshot()
      b.list.set({ ...state, ids: [...state.ids] })
    })
    b.show(sid('a'))
    b.show(sid('b'))
    expect(b.views()).toEqual([sid('b'), sid('a')])
    expect(b.retained()).toEqual([sid('a'), sid('b')])
  })
})
