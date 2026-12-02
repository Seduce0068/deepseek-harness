// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import type { ReactElement } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { GlobalStandardProps, SessionProviderComponent } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  allowAllAccess, bindSnapshotSelector, contextMenuHook, responsiveHooks, themeHooks,
} from '@deepseek-ai/dsh-client-test-runtime'
import { ConversationBodyHost } from '../src/client/skeleton/ConversationBodyHost.tsx'
import type { ConversationBodyHostProps } from '../src/client/contract/slots.ts'

const sid = (id: string): SessionId => id as SessionId

// Every fixture carries the resource hook the resources plugin merges into GlobalStandardProps.
const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined })) as GlobalStandardProps['useResource']
const noSessions = bindSnapshotSelector(createSnapshotStore<SessionListState>({
  ids: [], byId: {}, phase: 'ready', projectionsBySession: {},
}))
const noWorkspaces = bindSnapshotSelector(createSnapshotStore<WorkspaceSnapshot>({
  items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
}))
const noSessionStatus = bindSnapshotSelector(createSnapshotStore<SessionStatusSnapshot>(new Map()))

afterEach(() => { cleanup() })

/** Provider seat call observed by the fake; production renders the body or its empty branch. */
interface ProviderCall {
  readonly sessionId: SessionId | undefined
  readonly empty: boolean
}

function bench(main: SessionId | undefined, kept: readonly SessionId[]) {
  const mainStore = createSnapshotStore<SessionId | undefined>(main)
  const keptStore = createSnapshotStore<readonly SessionId[]>(kept)
  const providerCalls: ProviderCall[] = []
  const slotCalls: { key: string; crash: string | undefined }[] = []
  const SessionProvider: SessionProviderComponent = ({ sessionId, empty, children }) => {
    providerCalls.push({ sessionId, empty: empty !== undefined })
    return sessionId === undefined ? <>{empty?.() ?? null}</> : <>{children}</>
  }
  const renderSlot = ((key: string, _owner: object, opts?: { crash?: string }): ReactElement => {
    slotCalls.push({ key, crash: opts?.crash })
    return <div data-body={key} />
  }) as never
  const props: ConversationBodyHostProps = {
    SessionProvider,
    useMainSession: bindSnapshotSelector(mainStore),
    useKeepAliveSessions: bindSnapshotSelector(keptStore),
    renderSlot,
    usePanelInfo: selector => selector({ activePanelId: null }),
    useSessions: noSessions,
    useWorkspaces: noWorkspaces,
    useSessionStatus: noSessionStatus,
    useSessionRetainInfo: () => undefined,
    useResource,
    ...allowAllAccess,
    useContextMenu: contextMenuHook(),
    ...responsiveHooks(), ...themeHooks(),
  }
  const view = render(<ConversationBodyHost {...props} />)
  return { view, providerCalls, slotCalls, mainStore, keptStore }
}

describe('Conversation body host', () => {
  it('renders one body under the main-view Session with no added wrapper at the default limit', () => {
    const b = bench(sid('a'), [sid('a')])
    expect(b.providerCalls).toEqual([{ sessionId: sid('a'), empty: true }])
    // One `main.conversation` entry, addressed by id, with per-occurrence isolation and no wrapper element.
    expect(b.slotCalls).toEqual([{ key: 'main.conversation', crash: 'occurrence' }])
    expect(b.view.container.innerHTML).toBe('<div data-body="main.conversation"></div>')
  })

  it('renders every kept body and hides the ones that are not the main view', () => {
    const b = bench(sid('b'), [sid('b'), sid('a')])
    expect(b.providerCalls).toEqual([
      { sessionId: sid('b'), empty: true },
      { sessionId: sid('a'), empty: false },
    ])
    const bodies = [...b.view.container.querySelectorAll<HTMLElement>('[data-body]')]
    expect(bodies).toHaveLength(2)
    expect(bodies[0]?.style.display).not.toBe('none')
    expect(bodies[1]?.style.display).toBe('none')
  })

  it('renders the absent branch when no Session holds the main view', () => {
    const b = bench(undefined, [])
    expect(b.providerCalls).toEqual([{ sessionId: undefined, empty: true }])
    expect(b.view.container.innerHTML).toBe('<div data-body="main.conversation"></div>')
  })

  it('falls back to the main-view id while the kept list has not caught up', () => {
    const b = bench(sid('a'), [])
    expect(b.providerCalls).toEqual([{ sessionId: sid('a'), empty: true }])
    expect(b.view.container.innerHTML).toBe('<div data-body="main.conversation"></div>')
  })

  it('keeps the resident body mounted as the first Session appears', () => {
    const b = bench(undefined, [])
    const before = b.view.container.querySelector('[data-body]')
    expect(before).not.toBeNull()
    act(() => {
      b.keptStore.set([sid('a')])
      b.mainStore.set(sid('a'))
    })
    expect(b.view.container.querySelector('[data-body]')).toBe(before)
  })

  it('moves each Session body by identity when the main view switches', () => {
    const b = bench(sid('b'), [sid('b'), sid('a')])
    const [first, second] = [...b.view.container.querySelectorAll<HTMLElement>('[data-body]')]
    expect(second?.style.display).toBe('none')
    act(() => {
      b.keptStore.set([sid('a'), sid('b')])
      b.mainStore.set(sid('a'))
    })
    const [promoted, hidden] = [...b.view.container.querySelectorAll<HTMLElement>('[data-body]')]
    // Neither body is rebuilt: the hidden one becomes the main one and the previous main becomes hidden.
    expect(promoted).toBe(second)
    expect(hidden).toBe(first)
    expect(promoted?.style.display).not.toBe('none')
    expect(hidden?.style.display).toBe('none')
  })

  it('follows the kept list and the main view as they change', () => {
    const b = bench(sid('a'), [sid('a')])
    act(() => {
      b.keptStore.set([sid('b'), sid('a')])
      b.mainStore.set(sid('b'))
    })
    expect(b.providerCalls.slice(1)).toEqual([
      { sessionId: sid('b'), empty: true },
      { sessionId: sid('a'), empty: false },
    ])
    const bodies = [...b.view.container.querySelectorAll<HTMLElement>('[data-body]')]
    expect(bodies[1]?.style.display).toBe('none')
  })
})
