/** Retention of durable session-list snapshots: TTL expiry and record cap. */

import { afterEach, describe, expect, it } from 'vitest'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import {
  apply as storageJsonApply, Config as storageJsonConfig, inject as storageJsonInject, name as storageJsonName,
} from '@deepseek-ai/dsh-storage-json'
import {
  apply as storageDomainApply, Config as storageDomainConfig, inject as storageDomainInject, name as storageDomainName,
} from '@deepseek-ai/dsh-storage-domain'
import { ApiSessionList } from '../src/list.ts'
import { LIST_FORMAT_VERSION, listCacheDomainSpec } from '../src/list-cache-domain.ts'

const ownedContexts = new Set<Context>()
const ownedRoots = new Set<string>()
afterEach(async () => {
  await Promise.all([...ownedContexts].map(ctx => ctx.fiber.dispose()))
  ownedContexts.clear()
  await Promise.all([...ownedRoots].map(root => rm(root, { recursive: true, force: true })))
  ownedRoots.clear()
})

async function mountStorage(root: string): Promise<Context> {
  const ctx = new Context()
  ownedContexts.add(ctx)
  await ctx.plugin(Storage)
  await ctx.plugin(SessionProjectionRegistry)
  ctx.provide('sessionQuery', { listSessions: async () => [] } as never)
  await ctx.plugin(
    { name: storageJsonName, inject: storageJsonInject, apply: storageJsonApply, Config: storageJsonConfig },
    { root },
  )
  await ctx.plugin(
    { name: storageDomainName, inject: storageDomainInject, apply: storageDomainApply, Config: storageDomainConfig },
    { backend: 'json' },
  )
  return ctx
}

async function seed(root: string, key: string, savedAt: number): Promise<void> {
  const ctx = await mountStorage(root)
  const domain = await ctx.storageDomain.open(listCacheDomainSpec)
  await domain.table('snapshots').put(key, {
    identity: { formatVersion: LIST_FORMAT_VERSION, savedAt },
    rows: [],
    nextCursor: key,
  })
  await domain.close()
  await ctx.fiber.dispose()
  ownedContexts.delete(ctx)
}

describe('session-list cache retention', () => {
  it('removes snapshots older than the retention window', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-list-retention-'))
    ownedRoots.add(root)
    await seed(root, 'expired', 1)

    const ctx = await mountStorage(root)
    const list = new ApiSessionList(ctx, 8)
    await list.initialize()
    await list.listDelta({}, new AbortController().signal)

    await expect(access(join(root, 'session_list_cache', 'snapshots', 'expired.json'))).rejects.toThrow()
  })

  it('keeps a fresh snapshot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-list-retention-fresh-'))
    ownedRoots.add(root)
    await seed(root, 'fresh', Date.now())

    const ctx = await mountStorage(root)
    const list = new ApiSessionList(ctx, 8)
    await list.initialize()
    await list.listDelta({}, new AbortController().signal)

    await expect(access(join(root, 'session_list_cache', 'snapshots', 'fresh.json'))).resolves.toBeUndefined()
  })
})
