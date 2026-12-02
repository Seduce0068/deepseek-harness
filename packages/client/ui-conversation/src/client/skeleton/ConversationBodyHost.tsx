/** Root-resident Conversation body host; the main-view Session id selects the body. */
import { Activity } from 'react'
import type { ConversationBodyHostProps } from '../contract/slots.ts'

/**
 * Render the main Conversation body under the Session identity the main view
 * holds, plus the bodies the residency still keeps mounted.
 *
 * One body is the resident body: it keeps the Provider seat without a key, so
 * the shell that renders the Hero before a Session holds the main view is the
 * same subtree afterwards, and nothing wraps it. From the second kept body on,
 * every body is keyed by its Session id: React moves those subtrees by
 * identity when the main view moves between Sessions, so a body that is hidden
 * now is the body that shows when its Session returns, instead of a rebuild.
 * Each body is one `main.conversation` occurrence with its own crash
 * containment, so a failure in one Session leaves the other bodies' mounted
 * state alone.
 *
 * The body is the `empty` branch as well: the shell is resident, so it keeps
 * rendering its Hero when no Session holds the main view, and the Provider
 * hands it an explicitly absent binding. A kept body other than the main one
 * renders hidden: `Activity` keeps its DOM and state, hides it with
 * `display: none`, and destroys its effects until it shows again.
 * @param props - main-view Session hook, kept-view hook, Provider seat, and the declared Conversation body renderer.
 * @returns the id-addressed SessionProvider seats around the Conversation bodies.
 */
export function ConversationBodyHost({
  useMainSession, useKeepAliveSessions, SessionProvider, renderSlot,
}: ConversationBodyHostProps) {
  const sessionId = useMainSession(id => id)
  const kept = useKeepAliveSessions(ids => ids)
  // The residency precedes the main-view id by one publish; fall back to the id alone so the body never waits for it.
  const sessionIds = sessionId === undefined
    ? []
    : kept.includes(sessionId) ? kept : [sessionId, ...kept]
  if (sessionIds.length <= 1) {
    const body = renderSlot('main.conversation', {}, { crash: 'occurrence' })
    return (
      <SessionProvider sessionId={sessionIds[0]} empty={() => body}>
        {body}
      </SessionProvider>
    )
  }
  return (
    <>
      {sessionIds.map((id) => {
        const body = renderSlot('main.conversation', {}, { crash: 'occurrence' })
        // Every kept body carries the same boundary, so moving the main view only flips its mode and never
        // rebuilds the body.
        const occurrence = <Activity mode={id === sessionId ? 'visible' : 'hidden'}>{body}</Activity>
        const active = id === sessionId
        return (
          <SessionProvider
            key={id}
            sessionId={id}
            {...active ? { empty: () => occurrence } : {}}
          >
            {occurrence}
          </SessionProvider>
        )
      })}
    </>
  )
}
