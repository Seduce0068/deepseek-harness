/**
 * Session list cursor: full baseline, delta rows, tombstones, and idempotence.
 */

import { describe, expect, onTestFinished } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-api-remotes/client'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import {
  createClientTest, webApp,
} from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import { SessionManager } from '../src/client/sessions/manager.ts'
import type { SessionRemotes } from '../src/client/sessions/remotes.ts'
import { sessionWorld } from './remote/session.client.ts'

const S1 = 'fk-diff-1' as SessionId
const S2 = 'fk-diff-2' as SessionId
const S3 = 'fk-diff-3' as SessionId
const it = createClientTest({ roster: webApp.closure(['@deepseek-ai/dsh-api-gateway']) })

function summary(sessionId: SessionId, updatedAt = 100) {
  return { agentAvailable: true, sessionId, updatedAt, running: false, blank: false }
}

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length

describe(' SessionManager list cursor', () => {
  it('applies delta rows and tombstones without dropping known sessions', async ({ mock, remote }) => {
    mock.load(sessionWorld)
    const manager = new SessionManager(remote as unknown as SessionRemotes)
    onTestFinished(() => manager.dispose())

    const full = { items: [summary(S1), summary(S2)] }
    remote.session.list.mockResolvedValueOnce(ok(full))
    await manager.refreshList()
    expect(manager.getListSnapshot().items).toHaveLength(2)

    const delta = {
      items: [summary(S1, 200)],
      removed: [S2],
      nextCursor: 'next',
      protocolVersion: 1,
    }
    remote.session.list.mockResolvedValueOnce(ok(delta))
    await manager.refreshList()
    const rows = manager.getListSnapshot().items
    expect(rows).toHaveLength(1)
    expect(rows[0]?.sessionId).toBe(S1)
    expect(rows[0]?.updatedAt).toBe(200)
  })

  it('repeats a delta without changing the retained list', async ({ mock, remote }) => {
    mock.load(sessionWorld)
    const manager = new SessionManager(remote as unknown as SessionRemotes)
    onTestFinished(() => manager.dispose())

    remote.session.list.mockResolvedValueOnce(ok({ items: [summary(S1)] }))
    await manager.refreshList()
    const delta = { items: [], nextCursor: 'same', protocolVersion: 1 }
    remote.session.list.mockResolvedValue(ok(delta))
    await manager.refreshList()
    const before = JSON.stringify(manager.getListSnapshot().items)
    await manager.refreshList()
    expect(JSON.stringify(manager.getListSnapshot().items)).toBe(before)
  })

  it('inserts a newcomer where the host order places it, not at the tail', async ({ mock, remote }) => {
    mock.load(sessionWorld)
    const manager = new SessionManager(remote as unknown as SessionRemotes)
    onTestFinished(() => manager.dispose())

    // The host returns newest first, so S3 (updatedAt 200) belongs at the top.
    remote.session.list.mockResolvedValueOnce(ok({ items: [summary(S1, 100), summary(S2, 90)] }))
    await manager.refreshList()
    remote.session.list.mockResolvedValueOnce(ok({
      items: [summary(S3, 200)],
      nextCursor: 'next',
      protocolVersion: 1,
    }))
    await manager.refreshList()
    expect(manager.getListSnapshot().items.map(row => row.sessionId)).toEqual([S3, S1, S2])
  })

  it('retains the established order when a delta repeats known rows', async ({ mock, remote }) => {
    mock.load(sessionWorld)
    const manager = new SessionManager(remote as unknown as SessionRemotes)
    onTestFinished(() => manager.dispose())

    remote.session.list.mockResolvedValueOnce(ok({ items: [summary(S1)] }))
    await manager.refreshList()
    const delta = { items: [], nextCursor: 'same', protocolVersion: 1 }
    remote.session.list.mockResolvedValue(ok(delta))
    await manager.refreshList()
    const before = JSON.stringify(manager.getListSnapshot().items)
    await manager.refreshList()
    expect(JSON.stringify(manager.getListSnapshot().items)).toBe(before)
  })

  it('measures no-change transfer against the full baseline', async ({ mock, remote }) => {
    mock.load(sessionWorld)
    const manager = new SessionManager(remote as unknown as SessionRemotes)
    onTestFinished(() => manager.dispose())

    const rows = Array.from({ length: 20 }, (_, index) => summary(`fk-${index}` as SessionId, 100 + index))
    const full = { items: rows }
    remote.session.list.mockResolvedValueOnce(ok(full))
    await manager.refreshList()
    const beforeBytes = bytes(full)

    const noChange = { items: [], nextCursor: 'next', protocolVersion: 1 }
    remote.session.list.mockResolvedValueOnce(ok(noChange))
    await manager.refreshList()
    const afterBytes = bytes(noChange)
    expect(afterBytes).toBeLessThanOrEqual(beforeBytes * 0.5)
    expect(manager.getListSnapshot().items).toHaveLength(rows.length)
    process.stdout.write(`DIFF_MEASURE_JSON ${JSON.stringify({
      case: 'no-change', rows: rows.length, beforeBytes, afterBytes,
      ratio: afterBytes / beforeBytes,
    })}\n`)
  })
})
