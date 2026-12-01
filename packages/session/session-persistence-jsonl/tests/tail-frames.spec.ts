import { describe, expect, it, vi } from 'vitest'
import { collectTailFrames, tailFrameBudget } from '../src/tail-frames.ts'
import { compressZstdFrame, createZstdFrameDecoder, scanZstdFrames } from '../src/zstd.ts'

/** Build a concatenated artifact from one payload per frame. */
async function artifact(payloads: readonly string[]): Promise<Buffer> {
  const frames: Buffer[] = []
  for (const payload of payloads) frames.push(await compressZstdFrame(payload))
  return Buffer.concat(frames)
}

/** Decode one frame with a fresh decoder, matching the backend's single-use rule. */
function decoderFor(buffer: Buffer): (range: { start: number; end: number }) => Buffer {
  return (range) => {
    const decoder = createZstdFrameDecoder()
    let plain = Buffer.alloc(0)
    try {
      for (const chunk of decoder.decode(buffer, [range])) plain = Buffer.from(chunk)
    } finally {
      decoder.close()
    }
    return plain
  }
}

describe('collectTailFrames', () => {
  it('collects the contiguous suffix that satisfies the predicate', async () => {
    const buffer = await artifact(['a1\na2\n', 'b1\nb2\n', 'c1\nc2\n'])
    const { frames } = scanZstdFrames(buffer)
    const plain = collectTailFrames({
      frames,
      maxFrames: 3,
      decode: decoderFor(buffer),
      satisfied: text => text.toString('utf8').includes('c1'),
    })
    expect(plain?.toString('utf8')).toBe('c1\nc2\n')
  })

  it('extends backwards until an earlier frame satisfies the predicate', async () => {
    const buffer = await artifact(['a1\na2\n', 'b1\nb2\n', 'c1\nc2\n'])
    const { frames } = scanZstdFrames(buffer)
    const plain = collectTailFrames({
      frames,
      maxFrames: 3,
      decode: decoderFor(buffer),
      satisfied: text => text.toString('utf8').includes('b1'),
    })
    // The result is a suffix ending at the last frame, never a middle slice.
    expect(plain?.toString('utf8')).toBe('b1\nb2\nc1\nc2\n')
  })

  it('reports the newly prepended frame alongside the whole suffix', async () => {
    const buffer = await artifact(['a1\n', 'b1\n'])
    const { frames } = scanZstdFrames(buffer)
    const seen: string[] = []
    collectTailFrames({
      frames,
      maxFrames: 5,
      decode: decoderFor(buffer),
      satisfied: (_plain, added) => {
        seen.push(added.toString('utf8'))
        return false
      },
    })
    // `added` names only the frame just prepended, so counting stays linear.
    expect(seen).toEqual(['b1\n', 'a1\n'])
  })

  it('stops after one frame when the last frame already satisfies', async () => {
    const buffer = await artifact(['a1\n', 'b1\n'])
    const { frames } = scanZstdFrames(buffer)
    const decode = vi.fn(decoderFor(buffer))
    collectTailFrames({ frames, maxFrames: 5, decode, satisfied: () => true })
    expect(decode).toHaveBeenCalledTimes(1)
  })

  it('returns undefined when the bound is reached before the predicate holds', async () => {
    const buffer = await artifact(['a1\n', 'b1\n', 'c1\n'])
    const { frames } = scanZstdFrames(buffer)
    const plain = collectTailFrames({
      frames,
      maxFrames: 2,
      decode: decoderFor(buffer),
      satisfied: () => false,
    })
    expect(plain).toBeUndefined()
  })

  it('returns undefined without decoding when there are no frames', () => {
    const decode = vi.fn()
    const plain = collectTailFrames({
      frames: [],
      maxFrames: 3,
      decode,
      satisfied: () => true,
    })
    expect(plain).toBeUndefined()
    expect(decode).not.toHaveBeenCalled()
  })

  it('treats a non-positive bound as unusable', async () => {
    const buffer = await artifact(['a1\n'])
    const { frames } = scanZstdFrames(buffer)
    const decode = vi.fn(decoderFor(buffer))
    expect(collectTailFrames({ frames, maxFrames: 0, decode, satisfied: () => true }))
      .toBeUndefined()
    expect(decode).not.toHaveBeenCalled()
  })
})

describe('tailFrameBudget', () => {
  it('keeps the budget below the measured break-even share', () => {
    // Break-even measured at ~2.4% of frames; the budget must stay under it.
    expect(tailFrameBudget(27491)).toBeLessThan(27491 * 0.024)
  })

  it('scales with the artifact and stays monotonically non-decreasing', () => {
    const samples = [1, 44, 1000, 27491, 46622]
    const budgets = samples.map(total => tailFrameBudget(total))
    for (let index = 1; index < budgets.length; index += 1) {
      expect(budgets[index]!).toBeGreaterThanOrEqual(budgets[index - 1]!)
    }
  })

  it('always allows at least one frame for a non-empty artifact', () => {
    // A checkpoint resume needs exactly one frame, so a tiny artifact must not
    // be forced onto the full read by a budget of zero.
    expect(tailFrameBudget(1)).toBe(1)
    expect(tailFrameBudget(44)).toBe(1)
  })

  it('reports no usable budget for an unreadable artifact', () => {
    expect(tailFrameBudget(0)).toBe(0)
    expect(tailFrameBudget(-5)).toBe(0)
    expect(tailFrameBudget(Number.NaN)).toBe(0)
    expect(tailFrameBudget(Number.POSITIVE_INFINITY)).toBe(0)
  })
})
