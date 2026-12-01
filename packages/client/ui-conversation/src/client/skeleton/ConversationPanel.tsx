/** Root-scoped main occupant; Session binding belongs to the resident body host. */
import type { PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '../contract/slots.ts'

/**
 * Render the Conversation body host with optional current-Session binding.
 * @param props - main-slot inputs and the declared body-host renderer.
 * @returns the Conversation subtree.
 */
export function ConversationPanel({ renderSlot }: PropsRuntime<'main'> & PropsRenderSlots<'main.conversation.host'>) {
  return renderSlot('main.conversation.host', {})
}
