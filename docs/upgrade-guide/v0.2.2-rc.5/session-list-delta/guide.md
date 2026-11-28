---
kind: upgrade-guide
description: "Session list adds an optional cursor for delta reads; full reads remain the default."
---

# Session list delta reads

## Change

`session.follow` accepts an optional `throughSeq` (a durable log cut). A client that omits it receives the full opening snapshot as before. A resumed stream sends its current cursor as `throughSeq`, so the opening carries only the tail from that point and live events at or before the cursor are skipped. Assistant and projection baselines remain attached to the opening.

`session.list` accepts an optional opaque `cursor`. A client that omits it receives the full authorized snapshot exactly as before. A client that sends a cursor from a prior response receives only changed rows plus `removed` ids, `nextCursor`, and `protocolVersion: 1`. The snapshot backing a cursor is process-local; a restart or an unknown cursor falls back to a full snapshot.

`SessionListValue` adds optional `nextCursor`, `removed`, and `protocolVersion`. Clients that do not recognize these fields keep working: the response codec strips them and treats `items` as the full list.

## Migration

1. Keep calling `session.list({})` until the client understands `protocolVersion: 1`.
2. To enable delta reads, send the `nextCursor` from the previous response. Treat `removed` as session removals and apply `items` as upserts to the retained full list.
3. Reset the list cursor on reconnect or after an unknown-cursor fallback, then read the full list again.
4. For `session.follow`, let the client stream manage `throughSeq` on reopen; do not persist it across a process restart.
4. Do not persist a cursor across process restarts; it is intentionally process-local.
