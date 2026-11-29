/** Durable snapshots backing cursor-authorized delta session lists. */

import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'

/** Retention window for one delta snapshot. */
export const LIST_CACHE_TTL_MS = 86_400_000

/** Maximum number of retained snapshots. */
export const LIST_CACHE_MAX_RECORDS = 1000

/** Format generation of the stored list row set. */
export const LIST_FORMAT_VERSION = 1

const listRow = z.object({
  sessionId: z.string().min(1),
  updatedAt: z.number().int().nonnegative(),
  running: z.boolean(),
  agentAvailable: z.boolean(),
  formatStatus: z.enum(['current', 'migration-required']).optional(),
  blank: z.boolean(),
  parentSessionId: z.string().min(1).optional(),
  origin: z.enum(['subagent', 'side']).optional(),
  cwd: z.string().optional(),
  projections: z.object({
    kind: z.enum(['cached', 'sequenced']),
    asOfSeq: z.number().int().nonnegative(),
  }).optional(),
})

const listSnapshot = z.object({
  identity: z.object({
    formatVersion: z.number().int().nonnegative(),
    savedAt: z.number().int().nonnegative(),
  }),
  rows: z.array(listRow),
  nextCursor: z.string().min(1),
})

/** Stored shape of one connection's prior session list. */
export type ListSnapshotRecord = z.infer<typeof listSnapshot>

/** Disposable snapshot domain; stale records are discarded, never served. */
export const listCacheDomainSpec = defineDomain({
  name: 'session_list_cache',
  version: 1,
  invalidRecords: 'backup-and-skip',
  layout: 'per-record',
  tables: { snapshots: domainTable<string, ListSnapshotRecord>(listSnapshot) },
})
