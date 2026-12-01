/**
 * Trailing-frame selection for readers that need only the end of a session log.
 *
 * A session artifact is a concatenation of Zstandard frames. Opening a large
 * session currently decodes every frame and parses every line, but the display
 * tail and a projection checkpoint together need only the last frames. This
 * module owns the frame walk; callers supply the decoder and the condition that
 * says the collected plaintext is already sufficient.
 * @module dsh-session-persistence-jsonl/tail-frames
 */

import type { ZstdFrameRange } from './zstd.ts'

/** Inputs for {@link collectTailFrames}. */
export interface CollectTailFramesOptions {
  /** Complete frames of one artifact, in file order. */
  readonly frames: readonly ZstdFrameRange[]
  /** Hard bound on decoded frames; the walk fails rather than reading everything. */
  readonly maxFrames: number
  /** Decode one frame. Called at most `maxFrames` times. */
  readonly decode: (range: ZstdFrameRange) => Buffer
  /**
   * Report whether the plaintext collected so far is sufficient.
   * Called after each frame is prepended. `plain` is the whole suffix in file
   * order; `added` is the frame just prepended. Counting over `added` keeps the
   * walk linear, while predicates over `plain` rescan the suffix every step.
   */
  readonly satisfied: (plain: Buffer, added: Buffer) => boolean
}

/**
 * Decode trailing frames until the collected plaintext satisfies the caller.
 *
 * Frames are prepended in reverse order, so the result is always the
 * contiguous suffix of the artifact that ends at its last frame.
 * @param options - frames, bound, decoder, and sufficiency predicate.
 * @returns the concatenated plaintext of the collected suffix, or `undefined`
 *   when the bound is reached first or the artifact has no frames.
 */
export function collectTailFrames(options: CollectTailFramesOptions): Buffer | undefined {
  const { frames, maxFrames, decode, satisfied } = options
  if (frames.length === 0 || maxFrames < 1) return undefined
  const collected: Buffer[] = []
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    if (frames.length - index > maxFrames) return undefined
    const range = frames[index]
    if (range === undefined) break
    const added = decode(range)
    collected.unshift(added)
    const plain = Buffer.concat(collected)
    if (satisfied(plain, added)) return plain
  }
  return undefined
}
