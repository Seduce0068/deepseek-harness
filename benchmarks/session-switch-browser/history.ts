/** Synthetic current-generation histories for the Session-switch browser lane. */
import { brandString } from '@deepseek-ai/dsh-brand'
import { createAssistantMessage, createSystemMessage, createUserMessage, createToolResultMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { AssistantStreamAccumulator } from '@deepseek-ai/dsh-llm/assistant-stream'
import { Session, type SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-title'

/** Closed turns in each seeded Session. */
export const HISTORY_TURNS = 120

/** One seeded Session the lane switches between. */
export interface SwitchSession {
  /** Seeded identity; the sidebar row key and the Conversation body's `data-conversation-session`. */
  readonly id: string
  /** Session title shown in the sidebar, so a log names the Session a sample visited. */
  readonly title: string
  /** Text only this Session's newest reply carries, proving the rendered transcript belongs to it. */
  readonly sentinel: string
}

/** The two Sessions the lane alternates between, in the order it opens them. */
export const SWITCH_SESSIONS: readonly SwitchSession[] = [
  { id: 'benchmark-switch-a', title: 'SYNTHETIC_SWITCH_A', sentinel: 'SWITCH_SENTINEL_A' },
  { id: 'benchmark-switch-b', title: 'SYNTHETIC_SWITCH_B', sentinel: 'SWITCH_SENTINEL_B' },
]

/**
 * Create mixed prose, reasoning and tool history without reading user data.
 * @param session - identity, title and newest-reply sentinel of the fixture.
 * @returns Current Session JSONL accepted by the shared Web seeder.
 */
export function syntheticHistory(session: SwitchSession): string {
  const seeded = Session.create(brandString<SessionId>(session.id))
  for (let turn = 1; turn <= HISTORY_TURNS; turn++) {
    seeded.append('turn/start', { turn })
    seeded.append('step/start', { turn, step: 1 })
    if (turn === 1) seeded.append('system/message', {
      turn, step: 1, message: createSystemMessage(''),
    }, { surfaceOp: 'append' })
    const user = seeded.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Review synthetic change ' + String(turn) + ': 检查增量渲染。 '.repeat(30) }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    if (turn === 1) seeded.append('session/title', { title: session.title, messageSeqs: [user.seq], source: { kind: 'fallback' } })
    const callId = brandString<ToolCallId>('synthetic-tool-' + String(turn))
    const tool = turn % 6 === 0
    const code = turn % 12 === 0
      ? '\n\n```ts\n' + Array.from({ length: 60 }, (_, i) => 'const value' + String(i) + ' = ' + String(i)).join('\n') + '\n```'
      : ''
    const reasoning = 'Compare the synthetic module and test. '.repeat(40)
    const text = 'Synthetic answer ' + String(turn) + '. ' + 'Preserve ordering and validate the output. '.repeat(30) + code
      + (turn === HISTORY_TURNS ? '\n\n' + session.sentinel : '')
    const args = '{"path":"src/example.ts"}'
    const stream = new AssistantStreamAccumulator()
    let time = 1700000000000 + turn * 10000
    const push = (chunk: StreamChunk): void => { stream.push({ time: time++, chunk }) }
    for (const [index, block] of [{ type: 'reasoning' as const, text: reasoning }, { type: 'text' as const, text }].entries()) {
      push({ type: 'block-start', index, blockType: block.type })
      for (let offset = 0; offset < block.text.length; offset += 12) {
        push({ type: block.type === 'reasoning' ? 'reasoning-delta' : 'text-delta', index, text: block.text.slice(offset, offset + 12) })
      }
      push({ type: 'block-end', index, block })
    }
    if (tool) {
      push({ type: 'block-start', index: 2, blockType: 'tool-call' })
      for (let offset = 0; offset < args.length; offset += 8) {
        push({ type: 'tool-call-delta', index: 2, id: callId, ...offset === 0 ? { name: 'synthetic_tool' } : {}, argumentsDelta: args.slice(offset, offset + 8) })
      }
      push({ type: 'block-end', index: 2, block: { type: 'tool-call', id: callId, name: 'synthetic_tool', arguments: args } })
    }
    push({ type: 'usage', usage: { inputTokens: 4000, outputTokens: 800 } })
    push({ type: 'finish', reason: { kind: tool ? 'tool-calls' : 'stop' } })
    seeded.append('assistant/message', {
      turn, step: 1, stream: [...stream.snapshot()],
      message: createAssistantMessage({
        source: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
        content: [
          { type: 'reasoning', text: reasoning },
          { type: 'text', text },
          ...tool ? [{ type: 'tool-call' as const, id: callId, name: 'synthetic_tool', arguments: args }] : [],
        ],
      }),
      usage: { inputTokens: 4000, outputTokens: 800 },
    }, { surfaceOp: 'append' })
    if (tool) {
      const call = seeded.append('tool/call', { turn, step: 1, callId, name: 'synthetic_tool', arguments: args })
      seeded.append('tool/result', { turn, step: 1, message: createToolResultMessage({
        callId, isError: false, content: [{ type: 'text', text: 'Synthetic tool output line.\n'.repeat(160) }],
      }) }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
    }
    seeded.append('step/end', { turn, step: 1 })
    seeded.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  return [JSON.stringify({ type: 'session', version: SESSION_FORMAT_VERSION, id: '{{sessionId}}', createdAt: 1700000000000, cwd: '{{cwd}}', isSeeded: false, delegationDepth: 0 }), ...seeded.snapshotEvents().map(event => JSON.stringify(event)), ''].join('\n')
}
