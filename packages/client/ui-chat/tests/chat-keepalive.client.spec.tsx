// @vitest-environment jsdom
/** A hidden keep-alive panel reports zero geometry; reading state and saved positions must survive it. */
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useLayoutEffect, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatReading } from '../src/client/chat/use-chat-reading.ts'
import { ChatViewport } from '../src/client/chat/use-chat-viewport.ts'
import { ScrollFollow } from '../src/client/chat/use-scroll-follow.ts'
import { useChatScroll, type ChatScrollInput } from '../src/client/chat/use-chat-scroll.ts'
import { useProcessScroll } from '../src/client/chat/use-process-scroll.ts'

interface Box { height: number; content: number; top: number }

const frames = new Map<number, FrameRequestCallback>()
let nextFrame = 0

/** Run every queued animation frame once. */
function runFrames(): void {
  const pending = [...frames.values()]
  frames.clear()
  for (const callback of pending) callback(0)
}

/** Bind mutable, clamping scroll geometry to one element. */
function bindGeometry(element: HTMLElement, box: Box): void {
  Object.defineProperties(element, {
    clientHeight: { configurable: true, get: () => box.height },
    scrollHeight: { configurable: true, get: () => box.content },
    scrollTop: {
      configurable: true,
      get: () => Math.max(0, Math.min(box.top, Math.max(0, box.content - box.height))),
      set: (value: number) => { box.top = Math.max(0, Math.min(value, Math.max(0, box.content - box.height))) },
    },
    getBoundingClientRect: { configurable: true, value: () => new DOMRect(0, 0, 500, box.height) },
  })
}

/** A size observation whose only consumed field is the observed target. */
function resizeEntry(target: Element): ResizeObserverEntry {
  return {
    target, contentRect: new DOMRect(), borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [],
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = ++nextFrame
    frames.set(id, callback)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
})

afterEach(() => {
  try {
    cleanup()
  } finally {
    frames.clear()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})

function readingFixture() {
  const scroller = document.createElement('div')
  const column = document.createElement('div')
  column.dataset.chatFlow = ''
  scroller.append(column)
  document.body.append(scroller)
  const box: Box = { height: 400, content: 1_000, top: 0 }
  bindGeometry(scroller, box)
  const row = document.createElement('div')
  row.textContent = 'response'
  row.dataset.chatTurn = '4'
  row.dataset.chatAnchorKey = 'four'
  row.dataset.chatFlowKey = 'four'
  row.dataset.chatPagingAnchor = ''
  Object.defineProperty(row, 'getBoundingClientRect', { value: () => new DOMRect(0, -box.top, 500, 60) })
  column.append(row)
  const viewport = new ChatViewport()
  viewport.attach(scroller, column)
  viewport.updateTurns([{ turn: 4, anchorKey: 'four', prompt: '', response: '' }])
  const save = vi.fn()
  const publish = vi.fn()
  const reading = new ChatReading(viewport, { read: () => null, save }, {
    initialized: true, followingTail: false, activeTurn: 1,
  }, publish, new ScrollFollow(false, 25))
  const dispose = (): void => { viewport.detach(); scroller.remove() }
  return { box, scroller, viewport, reading, save, publish, dispose }
}

describe('reading samples with a hidden scrollport', () => {
  it('drops a pending sample and publishes nothing when the layout has no box', () => {
    const h = readingFixture()
    try {
      h.reading.onScroll({ metrics: { top: 100, floor: 600, height: 400 }, movedByReader: true })
      expect(h.reading.pending).toBe(true)
      h.box.height = 0
      h.box.content = 0
      h.reading.onScrollEnd()
      expect(h.save).not.toHaveBeenCalled()
      expect(h.publish).not.toHaveBeenCalled()
      expect(h.reading.pending).toBe(false)
    } finally {
      h.dispose()
    }
  })

  it('samples a visible layout and publishes its Turn', () => {
    const h = readingFixture()
    try {
      h.reading.onScroll({ metrics: { top: 100, floor: 600, height: 400 }, movedByReader: true })
      h.reading.onScrollEnd()
      expect(h.publish).toHaveBeenCalledWith({ initialized: true, followingTail: false, activeTurn: 4 })
      expect(h.save).toHaveBeenCalledOnce()
    } finally {
      h.dispose()
    }
  })

  it('resolves no Turn from a zero-size probe and keeps the published one', () => {
    const h = readingFixture()
    try {
      h.box.height = 0
      h.box.content = 0
      h.reading.refreshActiveTurn()
      expect(frames.size).toBe(1)
      runFrames()
      expect(h.publish).not.toHaveBeenCalled()

      h.box.height = 400
      h.box.content = 1_000
      h.reading.refreshActiveTurn()
      runFrames()
      expect(h.publish).toHaveBeenCalledWith({ initialized: true, followingTail: false, activeTurn: 4 })
    } finally {
      h.dispose()
    }
  })
})

function scrollInput(patch: Partial<ChatScrollInput>): ChatScrollInput {
  return {
    isOpen: true, order: [], firstSeq: null, lastKey: null, lastIsUser: false,
    steeringId: null, submissionId: null, submissionSteers: false, running: false,
    deferCompletedTurns: true, transcriptView: 'standard', loadedTurns: [], hasMore: false,
    loadingOlder: false, historyLoadStatus: 'idle', consumeOlder: vi.fn(() => false),
    loadOlder: vi.fn(), loadThrough: vi.fn(async () => {}),
    chatScroll: { read: () => null, save: vi.fn() },
    ...patch,
  }
}

/** The real Chat composition with one anchored Turn row and mutable scroll geometry. */
function KeepAlive({ input, box }: { readonly input: ChatScrollInput; readonly box: Box }) {
  const state = useChatScroll(input)
  return (
    <div
      ref={(element) => {
        state.listRef.current = element
        if (element !== null) bindGeometry(element, box)
      }}
      data-testid="scrollport"
      data-initialized={String(state.initialized)}
      data-following={String(state.followingTail)}
      data-turn={state.activeTurn === null ? '' : String(state.activeTurn)}
    >
      <div
        ref={(element) => {
          state.columnRef.current = element
          if (element !== null && element.childElementCount === 0) {
            const row = document.createElement('div')
            row.textContent = 'response'
            row.dataset.chatTurn = '5'
            row.dataset.chatAnchorKey = 'five'
            row.dataset.chatFlowKey = 'five'
            row.dataset.chatPagingAnchor = ''
            Object.defineProperty(row, 'getBoundingClientRect', {
              value: () => new DOMRect(0, -box.top, 500, 60),
            })
            element.append(row)
          }
        }}
        data-testid="column"
        data-chat-flow=""
      />
      <div data-chat-turn-spacer="" />
    </div>
  )
}

describe('keep-alive scroll state', () => {
  it('keeps a saved position through a hidden observation and restores it on return', () => {
    let observed: ResizeObserverCallback | undefined
    class Observer implements ResizeObserver {
      constructor(callback: ResizeObserverCallback) { observed = callback }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('ResizeObserver', Observer)
    const box: Box = { height: 400, content: 1_000, top: 0 }
    const save = vi.fn()
    const input = scrollInput({
      chatScroll: { read: () => ({ anchorKey: 'five', anchorTop: 0, scrollTop: 0 }), save },
      loadedTurns: [{ turn: 5, anchorKey: 'five', prompt: '', response: '' }],
    })
    const view = render(<KeepAlive input={input} box={box} />)
    const scroller = view.getByTestId('scrollport')
    const notify = observed
    const observer = new Observer(() => {})
    const reading = (): string[] => [scroller.dataset.following ?? '', scroller.dataset.turn ?? '']

    act(() => { runFrames() })
    expect(reading()).toEqual(['false', '5'])
    expect(save).toHaveBeenCalledOnce()
    expect(save.mock.calls[0]?.[0]).not.toBeNull()

    // A reader movement leaves pending sampling that hiding must not settle as a tail arrival.
    scroller.scrollTop = 120
    act(() => { fireEvent.scroll(scroller) })
    box.height = 0
    box.content = 0
    act(() => { notify?.([resizeEntry(scroller)], observer) })
    act(() => { vi.advanceTimersByTime(500) })
    expect(reading()).toEqual(['false', '5'])
    expect(save).toHaveBeenCalledOnce()

    box.height = 400
    box.content = 1_000
    act(() => { notify?.([resizeEntry(scroller)], observer) })
    act(() => { runFrames() })
    expect(reading()).toEqual(['false', '5'])
    expect(scroller.scrollTop).toBe(120)
    expect(save).toHaveBeenCalledOnce()

    // Following the tail, the zero-size observation must not land again or rewrite the cleared store.
    scroller.scrollTop = box.content - box.height
    act(() => { fireEvent.scroll(scroller) })
    expect(reading()).toEqual(['true', '5'])
    const savesBeforeHide = save.mock.calls.length
    box.height = 0
    box.content = 0
    act(() => { notify?.([resizeEntry(scroller)], observer) })
    expect(reading()).toEqual(['true', '5'])
    expect(save).toHaveBeenCalledTimes(savesBeforeHide)
  })
})

/**
 * A process body whose scroll geometry the test controls.
 * @param box - mutable geometry; a missing box keeps the jsdom default of no layout box.
 * @param hidden - wrap the body in a hidden ancestor.
 * @param api - receives the hook result for explicit initialization.
 */
function ProcessBody({ box, hidden = false, api }: {
  readonly box?: Box
  readonly hidden?: boolean
  readonly api?: { current: ReturnType<typeof useProcessScroll> | null }
}) {
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const scroll = useProcessScroll(bodyRef, contentRef, true, true)
  useLayoutEffect(() => {
    if (api !== undefined) api.current = scroll
  }, [api, scroll])
  return (
    <div hidden={hidden}>
      <div
        ref={(element) => {
          bodyRef.current = element
          if (element !== null && box !== undefined) bindGeometry(element, box)
        }}
        data-testid="process-body"
      >
        <div ref={contentRef} />
      </div>
      <output data-testid="process-edges" data-up={String(scroll.edges.canScrollUp)} data-down={String(scroll.edges.canScrollDown)} />
    </div>
  )
}

describe('process scroll with no layout box', () => {
  it('keeps follow intent and a pending initial position until a box returns', () => {
    let observed: ResizeObserverCallback | undefined
    class Observer implements ResizeObserver {
      constructor(callback: ResizeObserverCallback) { observed = callback }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('ResizeObserver', Observer)
    const box: Box = { height: 0, content: 1_000, top: 0 }
    const api: { current: ReturnType<typeof useProcessScroll> | null } = { current: null }
    const view = render(<ProcessBody box={box} api={api} />)
    const body = view.getByTestId('process-body')
    const edges = (): string[] => [view.getByTestId('process-edges').dataset.up ?? '', view.getByTestId('process-edges').dataset.down ?? '']
    const notify = observed
    const observer = new Observer(() => {})

    act(() => { notify?.([], observer) })
    expect(edges()).toEqual(['false', 'true'])

    api.current?.initialize('bottom')
    box.height = 0
    box.content = 0
    act(() => { notify?.([], observer) })
    expect(edges()).toEqual(['false', 'true'])

    box.height = 400
    box.content = 1_000
    act(() => { notify?.([], observer) })
    expect(body.scrollTop).toBe(600)
    expect(edges()).toEqual(['true', 'false'])
  })

  it('leaves a hidden body untouched and updates its edges once visible', () => {
    let observed: ResizeObserverCallback | undefined
    class Observer implements ResizeObserver {
      constructor(callback: ResizeObserverCallback) { observed = callback }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('ResizeObserver', Observer)
    const box: Box = { height: 400, content: 1_000, top: 0 }
    const view = render(<ProcessBody box={box} hidden />)
    const readEdges = (): string[] => [view.getByTestId('process-edges').dataset.up ?? '', view.getByTestId('process-edges').dataset.down ?? '']
    const notify = observed
    const observer = new Observer(() => {})

    act(() => { notify?.([], observer) })
    expect(readEdges()).toEqual(['false', 'false'])

    view.rerender(<ProcessBody box={box} />)
    act(() => { notify?.([], observer) })
    expect(readEdges()).toEqual(['false', 'true'])
  })
})
