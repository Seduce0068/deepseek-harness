/** Host list cursor: full snapshot, no-change delta, and removal tombstone. */

import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session'
import Storage from '@deepseek-ai/dsh-storage'
import {
  apply as storageJsonApply, Config as storageJsonConfig, inject as storageJsonInject, name as storageJsonName,
} from '@deepseek-ai/dsh-storage-json'
import {
  apply as storageDomainApply, Config as storageDomainConfig, inject as storageDomainInject, name as storageDomainName,
} from '@deepseek-ai/dsh-storage-domain'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import { createSessionTestRemote, type TestSessionRemote } from './test-remote.ts'

const ownedContexts = new Set<Context>()
const ownedRoots = new Set<string>()
afterEach(async () => {
  await Promise.all([...ownedContexts].map(ctx => ctx.fiber.dispose()))
  ownedContexts.clear()
  await Promise.all([...ownedRoots].map(root => rm(root, { recursive: true, force: true })))
  ownedRoots.clear()
})

async function harness(): Promise<{ ctx: Context; remote: TestSessionRemote }> {
  const ctx = new Context()
  ownedContexts.add(ctx)
  const root = await mkdtemp(join(tmpdir(), 'dsh-list-cursor-'))
  ownedRoots.add(root)
  await ctx.plugin(Storage)
  await ctx.plugin({ name: storageJsonName, inject: storageJsonInject, apply: storageJsonApply, Config: storageJsonConfig }, { root })
  await ctx.plugin({ name: storageDomainName, inject: storageDomainInject, apply: storageDomainApply, Config: storageDomainConfig }, { backend: 'json' })
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  return {
    ctx,
    remote: await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'p', model: 'm' }),
      cwd: root,
    }),
  }
}

describe('ApiSessionController.list cursor', () => {
  it('returns a full snapshot then an empty no-change delta', async () => {
    const { remote } = await harness()
    const first = await remote.list({})
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.value.protocolVersion).toBe(2)
    // A client must be able to tell a full snapshot from a delta; without this
    // marker it would apply the snapshot as a delta and never shrink its list.
    expect(first.value.full).toBe(true)
    expect(first.value.removed).toBeUndefined()
    expect(typeof first.value.nextCursor).toBe('string')
    const cursor = first.value.nextCursor!
    const second = await remote.list({ cursor })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.value.items).toHaveLength(0)
    expect(second.value.removed).toHaveLength(0)
    expect(second.value.protocolVersion).toBe(2)
    expect(second.value.full).toBeUndefined()
    expect(second.value.nextCursor).not.toBe(cursor)
  })

  it('falls back to a full snapshot for an unknown cursor', async () => {
    const { remote } = await harness()
    const result = await remote.list({ cursor: 'not-a-cursor' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.protocolVersion).toBe(2)
    expect(result.value.full).toBe(true)
    expect(Array.isArray(result.value.items)).toBe(true)
  })
})
