/** Conversation bodies kept mounted while their Session is not the main view. */
import type { ISessions, SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** No mounted body; identity-stable, so the hook publishes only real changes. */
const NO_VIEWS: readonly SessionId[] = Object.freeze([])

/**
 * Mounted Conversation bodies, most recently shown as the main view first.
 *
 * The state records only which Session the main view shows and the order in which Sessions held it. Each pass keeps
 * at most the configured number of bodies, the main-view Session included, and releases the rest. Every held Session
 * keeps one `keepAliveViews` reference with the `conversation` facet, so its assembled body survives the main view
 * leaving it and the hidden body can still render. The main-view Session itself is retained here as well: that
 * reference outlives the main view's own one for the step that switches Sessions, so the body never rebuilds from an
 * unloaded history.
 *
 * The main-view Session is never evicted, a Session the list no longer holds is pruned at the next pass, and an id
 * outside the limit leaves the order, so it returns only when the main view shows it again.
 */
export class KeepAliveSessionViews {
  /** Sessions currently kept, most recent first; the main-view Session leads while it exists. */
  private order: SessionId[] = []
  private current: SessionId | undefined
  private readonly held = new Map<SessionId, SessionReference>()
  private snapshot: readonly SessionId[] = NO_VIEWS
  private readonly listeners = new Set<() => void>()
  private syncing = false
  /** Incremented by every pass request, so a running pass repeats while requests arrive during it. */
  private requests = 0

  /** Kept Session ids for the host to mount, main-view Session first. */
  readonly views: ObservableSnapshot<readonly SessionId[]> = {
    getSnapshot: () => this.snapshot,
    subscribe: (listener) => {
      this.listeners.add(listener)
      return () => { this.listeners.delete(listener) }
    },
  }

  /**
   * @param sessions - Session Controller owning the retained references.
   * @param mainSession - main-view Session identity; absent while no Session holds the main view.
   * @param limit - Host-synced count of mounted bodies including the main-view Session; absent until a value arrives,
   * and missing entirely from a browser activation whose Host build does not declare the field.
   */
  constructor(
    private readonly sessions: Pick<ISessions, 'list' | 'retain'>,
    private readonly mainSession: ObservableSnapshot<SessionId | undefined>,
    private readonly limit: ObservableSnapshot<number | undefined> | undefined,
  ) {}

  /**
   * Follow the main-view Session, the Session list, and the limit.
   * @returns disposer that stops following and releases every kept Session.
   */
  start(): () => void {
    const follow = (): void => { this.show(this.mainSession.getSnapshot()) }
    const stops = [
      this.mainSession.subscribe(follow),
      this.sessions.list.subscribe(follow),
      ...(this.limit === undefined ? [] : [this.limit.subscribe(follow)]),
    ]
    follow()
    return () => {
      for (const stop of stops) stop()
      this.order = []
      this.current = undefined
      this.sync()
    }
  }

  /**
   * Record the Session the main view shows now and sync.
   * @param sessionId - Session the main view shows, or undefined when it shows none.
   */
  show(sessionId: SessionId | undefined): void {
    if (sessionId === undefined) {
      this.current = undefined
      this.order = []
    } else {
      this.current = sessionId
      this.order = [sessionId, ...this.order.filter(id => id !== sessionId)]
    }
    this.sync()
  }

  /**
   * Hold exactly the Sessions the current state selects, retaining before releasing. Retaining publishes the Session
   * list synchronously, so a re-entrant call only records its request and the running pass repeats.
   */
  private sync(): void {
    this.requests++
    if (this.syncing) return
    this.syncing = true
    try {
      let handled: number
      do {
        handled = this.requests
        this.order = this.selected()
        const wanted = new Set(this.order)
        for (const sessionId of this.order) {
          if (!this.held.has(sessionId)) this.acquire(sessionId)
        }
        for (const [sessionId, reference] of [...this.held]) {
          if (wanted.has(sessionId)) continue
          this.held.delete(sessionId)
          reference.release()
        }
      } while (this.requests !== handled)
      this.publish()
    } finally {
      this.syncing = false
    }
  }

  /** The Sessions to keep, in order: the main-view Session then the most recently shown others up to the limit. */
  private selected(): SessionId[] {
    const current = this.current
    if (current === undefined) return []
    const { byId } = this.sessions.list.getSnapshot()
    const limit = Math.max(1, this.limit?.getSnapshot() ?? 1)
    const eligible = this.order.filter(id => id === current || byId[id] !== undefined)
    return [current, ...eligible.filter(id => id !== current).slice(0, limit - 1)]
  }

  private acquire(sessionId: SessionId): void {
    try {
      this.held.set(sessionId, this.sessions.retain(sessionId, {
        source: 'keepAliveViews', facets: { conversation: true },
      }))
    } catch (error: unknown) {
      // Without the reference the body still renders through the binding it borrows, but its history can unload;
      // the next pass over the list, the main view, or the limit tries again.
      console.warn('keep-alive Conversation view retention failed:', error)
    }
  }

  private publish(): void {
    const next = this.order
    const unchanged = next.length === this.snapshot.length && next.every((id, index) => id === this.snapshot[index])
    if (unchanged) return
    this.snapshot = next.length === 0 ? NO_VIEWS : [...next]
    for (const listener of [...this.listeners]) listener()
  }
}
