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

/**
 * Share of an artifact's frames a trailing read may decode.
 *
 * Decoding one frame per call costs far more than one batched pass over all
 * frames (the decoder is single-use, so a trailing read mints one per frame).
 * Measured on a 36.5 MB session (27,491 frames, full batched read 926 ms):
 * 1% of frames took 155 ms (0.17x, a win), 5% took 1,916 ms (2.07x, a loss).
 * The break-even sits near 2.4%, so this share stays below it.
 */
export const TAIL_FRAME_SHARE = 0.02

/**
 * Frame budget for a trailing read of one artifact.
 *
 * Below the budget the trailing read is cheaper than decoding everything;
 * above it the caller must fall back to one batched pass.
 * @param totalFrames - complete frames in the artifact.
 * @returns frames the trailing read may decode, or `0` when nothing is readable.
 */
export function tailFrameBudget(totalFrames: number): number {
  if (!Number.isSafeInteger(totalFrames) || totalFrames < 1) return 0
  return Math.max(1, Math.floor(totalFrames * TAIL_FRAME_SHARE))
}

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
