/** Root-resident Conversation body host; the main-view Session id selects the body. */
import type { ConversationBodyHostProps } from '../contract/slots.ts'

/**
 * Render the main Conversation body under the Session identity the main view
 * holds, instead of the ambient optional-Session binding.
 *
 * The body is the `empty` branch as well: the shell is resident, so it keeps
 * rendering its Hero when no Session holds the main view, and the Provider
 * hands it an explicitly absent binding. The occupant is unchanged — one
 * `main.conversation` entry, addressed by id.
 * @param props - main-view Session hook, Provider seat, and the declared Conversation body renderer.
 * @returns the id-addressed SessionProvider seat around the Conversation body.
 */
export function ConversationBodyHost({
  useMainSession, SessionProvider, renderSlot,
}: ConversationBodyHostProps) {
  const sessionId = useMainSession(id => id)
  const body = renderSlot('main.conversation', {})
  return (
    <SessionProvider sessionId={sessionId} empty={() => body}>
      {body}
    </SessionProvider>
  )
}
