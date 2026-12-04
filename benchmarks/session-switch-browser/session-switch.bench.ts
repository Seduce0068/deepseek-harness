/**
 * Required browser budget for switching between two visited Sessions of a synthetic long history.
 *
 * A switch spends time in four production segments: retiring the previous main reference and retaining the
 * target (`packages/client/ui-workspace/src/client/navigation.ts` `replaceMain`), releasing the previous
 * reference, folding the target's window (`packages/client/ui-conversation/src/client/conversation/assembly.ts`
 * `foldWindow`), and committing the new Conversation body
 * (`packages/client/ui-conversation/src/client/skeleton/ConversationContent.tsx` callback ref). Only the whole
 * user path is separable from outside the Client: the fold runs in one synchronous publish chain behind a
 * retained reference, and the commit is one React commit, so an external observer cannot attribute the
 * interval between the trusted click and the rendered transcript to those segments without instrumenting
 * production code. This lane therefore budgets the end-to-end path (trusted sidebar click, newest turn row
 * and composer attached, then two animation frames) and logs the Conversation commit (MutationObserver) and
 * the paint offset (two animation frames) as diagnostics only. Fold cost on its own stays with the Node worker
 * in `benchmarks/conversation-fold`, which measures the same fold without a browser.
 *
 * Run `pnpm run test:bench` to build libraries, workers, and Web artifacts before the serial inventory, or
 * `pnpm exec vitest run --config vitest.bench.config.ts benchmarks/session-switch-browser` once artifacts exist.
 * The fixture synthesizes two Sessions of mixed-language prompts, prose, reasoning, 10 code fences, and 20 tool
 * results each; every newest reply ends with a Session-specific sentinel so the rendered transcript proves which
 * Session the switch landed on. No model, tool, network, recorded Session, or private Harness home supplies it.
 * The budget is the reviewed expectation for the hosted runner class times the shared variance headroom; the
 * recorded medians and their derivation are constants below. A bilingual README is deferred until an authored
 * Chinese counterpart exists, because the documentation gate requires the pair.
 */
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import { expect, it } from 'vitest'
import { launchWebScaffold, seedSession, watchConsole, webSnapshotMode } from '../../apps/web/tests/scaffold.ts'
import { newEnglishPage } from '../../apps/web/tests/support.ts'
import { PERFORMANCE_BUDGET_HEADROOM } from '../support/calibration.ts'
import { recordTimings, type BenchmarkCase } from '../support/scaling-report.ts'
import { HISTORY_TURNS, SWITCH_SESSIONS, syntheticHistory, type SwitchSession } from './history.ts'

/** Fresh scaffold world and browser per sample. */
const SAMPLES = 3
const VIEWPORT_HEIGHT = 1000
const BODY = '[data-conversation-content]'
const TAIL = '[data-chat-flow-key^="9:turn-tail"]'
const COMPOSER = '[data-composer-input][contenteditable="true"]'
const SESSION_ATTRIBUTE = 'data-conversation-session'
/** Bench-only overlay that asks the Host row for two resident bodies. */
const KEEP_ALIVE_OVERLAY = process.env.DSH_BENCH_KEEP_ALIVE === '2'
  ? fileURLToPath(new URL('./keep-alive-2.overlay.yml', import.meta.url))
  : undefined
/** Bench-only client probe that records retain / fold / release boundaries from public services. */
const SEGMENT_OVERLAY = fileURLToPath(new URL('./segment-probe.overlay.yml', import.meta.url))
const SEGMENT_PROBE_ANCHOR = fileURLToPath(new URL('./probe/package.json', import.meta.url))
/**
 * Expected revisit-switch duration on the standard hosted runner class, before variance headroom.
 * Three runs of three browsers on the development machine (AMD Ryzen 5 3600, 12 threads, Linux, headless
 * Chromium) recorded per-direction medians from 280.7 ms to 312.5 ms and single samples from 263.9 ms to
 * 344.8 ms; the expectation is the slowest recorded median rounded up. No CI time scale is applied: this
 * host's single-thread class sits beside the reviewed `github-ubuntu-24.04` profile, unlike the arm64
 * calibration reference that `ciTimeBudget` converts from. Chromium cannot report process CPU time for the
 * page's work, so the measured interval is split instead of attributed: the Host reads the seeded Session
 * log, which the page cache usually holds, over loopback.
 */
const EXPECTED_SWITCH_CI_MS = 320
const SWITCH_BUDGET_MS = Math.ceil(EXPECTED_SWITCH_CI_MS * PERFORMANCE_BUDGET_HEADROOM)
/** Estimated storage-wait share: one Host Session-log read whose pages the file cache usually holds. */
const IO_SHARE = 0.05
const CASE: BenchmarkCase = {
  id: 'session-switch-browser',
  measures: `Chromium on the built Web GUI: a trusted sidebar click that revisits one of two ${String(HISTORY_TURNS)}-turn Sessions, through the rendered newest turn row and composer to two animation frames.`,
  affects: 'Alternating between visited Sessions in the Web GUI sidebar.',
}

/** In-page probe state for one switch; zero means the event has not been observed yet. */
interface SwitchProbe {
  trusted: boolean
  clickAt: number
  commitAt: number
  rowsAt: number
  composerAt: number
  paintAt: number
}

/** Public-service boundaries of one switch on the page clock; zero means unobserved. */
interface SegmentSample {
  readonly retainAt: number
  readonly releaseAt: number
  readonly foldAt: number
}

/** One measured switch. */
interface SwitchSample {
  /** Seeded identity of the Session the switch opened. */
  readonly direction: string
  /** Trusted click → target Conversation body committed, from the MutationObserver; diagnostic only. */
  readonly commitMs: number | null
  /** Trusted click → newest turn row of the target Session attached with its sentinel text. */
  readonly rowsMs: number
  /** Trusted click → composer attached inside the target body. */
  readonly composerMs: number
  /** Composer attached → two animation frames; diagnostic only. */
  readonly paintAfterReadyMs: number
  /** Trusted click → two animation frames after readiness; the budgeted endpoint. */
  readonly e2eMs: number
  /** Page clock of the trusted click, so segment marks can be compared to it. */
  readonly clickAt?: number
  /** Segment boundaries from the bench-only client probe, when it was armed. */
  readonly segments?: SegmentSample
}

function expectSwitchWithinBudget(value: number, budget = SWITCH_BUDGET_MS): void {
  expect(value).toBeLessThanOrEqual(budget)
}

function median(values: number[]): number {
  expect(values.length).toBeGreaterThan(0)
  return values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]!
}

function sessionRow(session: SwitchSession): string {
  return `[data-row-key="session:${session.id}"]`
}

async function painted(page: Page): Promise<void> {
  // Two rAF callbacks include a rendering opportunity, not a GPU presentation timestamp.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
}

/** Expand the workspace group unless its Session rows are already rendered. */
async function openWorkspaceGroup(page: Page, session: SwitchSession): Promise<void> {
  if (await page.locator(sessionRow(session)).count() > 0) return
  await page.locator('[role="treeitem"]').first().click()
  await page.locator(sessionRow(session)).waitFor()
}

/** Wait until the target Session's newest rows and composer are rendered (warm-up only, not timed). */
async function waitForSessionShown(page: Page, session: SwitchSession): Promise<void> {
  await page.waitForFunction(({ attribute, bodySelector, tailSelector, composerSelector, targetId, sentinel }) => {
    const visible = (element: Element): boolean =>
      element instanceof HTMLElement
      && (element.checkVisibility?.({ checkVisibilityCSS: true }) ?? element.getClientRects().length > 0)
    const body = [...document.querySelectorAll(`${bodySelector}[${attribute}="${targetId}"]`)]
      .find(element => visible(element))
    if (body === undefined) return false
    if (body.querySelectorAll(tailSelector).length === 0) return false
    if (body.querySelector(composerSelector) === null) return false
    return (body.textContent ?? '').includes(sentinel)
  }, {
    attribute: SESSION_ATTRIBUTE, bodySelector: BODY, tailSelector: TAIL,
    composerSelector: COMPOSER, targetId: session.id, sentinel: session.sentinel,
  })
  await painted(page)
}

/**
 * Arm the public-service segment probe for one switch.
 * @param page - page whose sidebar will receive the click.
 * @param target - Session the click opens.
 * @param from - Session currently holding the main view.
 */
async function armSegmentsProbe(page: Page, target: SwitchSession, from: SwitchSession): Promise<void> {
  await page.evaluate(({ id, fromId }) => {
    const probe = Reflect.get(globalThis, '__dshSegmentProbe') as
      { arm?: (id: string, from: string) => void } | undefined
    if (probe?.arm === undefined) throw new Error('segment probe is not mounted')
    probe.arm(id, fromId)
  }, { id: target.id, fromId: from.id })
}

/**
 * Install the page-side probe that timestamps one switch from its trusted click.
 * @param page - page whose sidebar will receive the click.
 * @param target - Session the click opens, including the sentinel its newest reply carries.
 */
async function armSwitchProbe(page: Page, target: SwitchSession): Promise<void> {
  await page.evaluate(({ targetId, sentinel, bodySelector, tailSelector, composerSelector, attribute }) => {
    const probe = { trusted: false, clickAt: 0, commitAt: 0, rowsAt: 0, composerAt: 0, paintAt: 0 }
    Reflect.set(globalThis, '__dshSwitchProbe', probe)
    const rowSelector = '[data-row-key="session:' + targetId + '"]'
    // A kept body can be present but hidden. Only the visible occurrence proves
    // the switch; otherwise a resident target would timestamp the commit before
    // the sidebar click reveals it.
    const visible = (element: Element): boolean =>
      element instanceof HTMLElement
      && (element.checkVisibility?.({ checkVisibilityCSS: true }) ?? element.getClientRects().length > 0)
    const targetBody = (): Element | null =>
      [...document.querySelectorAll(bodySelector + '[' + attribute + '="' + targetId + '"]')]
        .find(element => visible(element)) ?? null
    // Only transcript text proves the new Session rendered; the composer mirrors its draft elsewhere.
    const showsSentinel = (root: Element): boolean => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if (!node.textContent?.includes(sentinel)) continue
        const parent = node.parentElement
        if (parent !== null && parent.checkVisibility({ checkVisibilityCSS: true })
          && parent.closest('[data-composer-card]') === null) return true
      }
      return false
    }
    const rowsAttached = (): boolean => {
      const body = targetBody()
      return body !== null
        && body.querySelectorAll(tailSelector).length > 0
        && showsSentinel(body)
    }
    const composerAttached = (): boolean => {
      const body = targetBody()
      return body !== null && body.querySelector(composerSelector) !== null
    }
    // Attribute and subtree mutations timestamp the commit inside the frame that renders it.
    const observer = new MutationObserver(() => {
      if (probe.clickAt === 0 || probe.commitAt !== 0) return
      if (targetBody() !== null) probe.commitAt = performance.now()
    })
    // Activity hides and reveals a kept body through inline style; the observer
    // must timestamp the reveal, not only a fresh body's attribute.
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ['data-conversation-session', 'style', 'hidden', 'aria-hidden', 'class'],
      childList: true,
      subtree: true,
    })
    const poll = (): void => {
      if (probe.clickAt === 0) { requestAnimationFrame(poll); return }
      if (probe.commitAt === 0 && targetBody() !== null) probe.commitAt = performance.now()
      if (probe.rowsAt === 0 && rowsAttached()) probe.rowsAt = performance.now()
      if (probe.composerAt === 0 && composerAttached()) probe.composerAt = performance.now()
      if (probe.rowsAt !== 0 && probe.composerAt !== 0) {
        observer.disconnect()
        // The second callback follows a rendering opportunity for the state observed above.
        requestAnimationFrame(() => requestAnimationFrame(() => { probe.paintAt = performance.now() }))
        return
      }
      requestAnimationFrame(poll)
    }
    requestAnimationFrame(poll)
    const onClick = (event: MouseEvent): void => {
      const clicked = event.target
      if (probe.clickAt !== 0 || !(clicked instanceof Element) || clicked.closest(rowSelector) === null) return
      document.removeEventListener('click', onClick, true)
      probe.trusted = event.isTrusted
      probe.clickAt = performance.now()
    }
    document.addEventListener('click', onClick, true)
  }, {
    targetId: target.id,
    sentinel: target.sentinel,
    bodySelector: BODY,
    tailSelector: TAIL,
    composerSelector: COMPOSER,
    attribute: SESSION_ATTRIBUTE,
  })
}

/**
 * Click the target Session's sidebar row and resolve the probe once two frames prove readiness.
 * @param page - page holding the sidebar row.
 * @param target - Session the click opens.
 * @param from - Session currently rendered, asserted so a no-op click cannot pass as a switch.
 * @returns the measured switch, with the budgeted end-to-end interval and its diagnostics.
 */
async function measureSwitch(
  page: Page,
  target: SwitchSession,
  from: SwitchSession,
  segments = false,
): Promise<SwitchSample> {
  const row = page.locator(sessionRow(target))
  await row.waitFor()
  const current = await page.evaluate(({ bodySelector, attribute }) => {
    const visible = (element: Element): boolean =>
      element instanceof HTMLElement
      && (element.checkVisibility?.({ checkVisibilityCSS: true }) ?? element.getClientRects().length > 0)
    for (const body of document.querySelectorAll(bodySelector)) {
      if (visible(body)) return body.getAttribute(attribute)
    }
    return null
  }, { bodySelector: BODY, attribute: SESSION_ATTRIBUTE })
  expect(current).toBe(from.id)
  if (segments) await armSegmentsProbe(page, target, from)
  await armSwitchProbe(page, target)
  await row.click()
  await page.waitForFunction(() => {
    const probe = Reflect.get(globalThis, '__dshSwitchProbe') as SwitchProbe | undefined
    return probe !== undefined && probe.paintAt > 0
  }, undefined, { timeout: 30_000 })
  const probe = await page.evaluate(() => {
    const observed = Reflect.get(globalThis, '__dshSwitchProbe') as SwitchProbe | undefined
    Reflect.deleteProperty(globalThis, '__dshSwitchProbe')
    if (observed === undefined) throw new Error('switch probe was not installed')
    return observed
  })
  const segmentSample = segments
    ? await page.evaluate(() => {
      const observed = Reflect.get(globalThis, '__dshSegmentProbe') as
        { sample?: () => SegmentSample | null } | undefined
      return observed?.sample?.() ?? null
    })
    : undefined
  if (!probe.trusted || probe.clickAt === 0 || probe.rowsAt === 0 || probe.composerAt === 0 || probe.paintAt === 0) {
    throw new Error(`switch probe missed a trusted click or readiness: ${JSON.stringify(probe)}`)
  }
  return {
    direction: target.id,
    commitMs: probe.commitAt === 0 ? null : probe.commitAt - probe.clickAt,
    rowsMs: probe.rowsAt - probe.clickAt,
    composerMs: probe.composerAt - probe.clickAt,
    paintAfterReadyMs: probe.paintAt - probe.composerAt,
    e2eMs: probe.paintAt - probe.clickAt,
    ...(segments ? { clickAt: probe.clickAt } : {}),
    ...(segmentSample === undefined || segmentSample === null ? {} : { segments: segmentSample }),
  }
}

it('reports the retention, fold, release, commit and paint segments of a revisit switch', async () => {
  if (webSnapshotMode() !== 'replay') throw new Error('browser benchmarks require keyless replay mode')
  const [first, second] = SWITCH_SESSIONS
  if (first === undefined || second === undefined) throw new Error('the lane needs two Sessions')
  const samples = Number(process.env.DSH_SEGMENT_SAMPLES ?? '1')
  if (!Number.isInteger(samples) || samples < 1) throw new Error('DSH_SEGMENT_SAMPLES must be a positive integer')
  const scaffold = await launchWebScaffold({
    extraOverlayPath: KEEP_ALIVE_OVERLAY === undefined ? SEGMENT_OVERLAY : [SEGMENT_OVERLAY, KEEP_ALIVE_OVERLAY],
    extraInstallAnchors: [SEGMENT_PROBE_ANCHOR],
  })
  if (KEEP_ALIVE_OVERLAY !== undefined) {
    scaffold.ctx.clientModules.overrideSyncedConfig('@deepseek-ai/dsh-client-ui-conversation', { keepAliveViews: 2 })
  }
  const browser = await chromium.launch({ headless: true })
  try {
    for (const session of SWITCH_SESSIONS) await seedSession(scaffold, syntheticHistory(session), session.id)
    const page = await newEnglishPage(browser, VIEWPORT_HEIGHT)
    page.setDefaultTimeout(60_000)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]')
    await openWorkspaceGroup(page, first)
    // Visit both first; the measured switch is the revisit path.
    for (const session of SWITCH_SESSIONS) {
      await page.locator(sessionRow(session)).click()
      await waitForSessionShown(page, session)
    }
    await page.waitForFunction(() => Reflect.has(globalThis, '__dshSegmentProbe'), undefined, { timeout: 20_000 })
    // The warm-up ends on the second Session; alternate the measured direction.
    const collected: { retain: number; fold: number | null; release: number | null; commit: number; paint: number }[] = []
    for (let index = 0; index < samples; index++) {
      const target = index % 2 === 0 ? first : second
      const from = index % 2 === 0 ? second : first
      const sample = await measureSwitch(page, target, from, true)
      const observed = sample.segments
      if (observed === undefined) throw new Error('segment probe returned no sample')
      const clickAt = sample.clickAt ?? 0
      expect(clickAt).toBeGreaterThan(0)
      expect(observed.retainAt).toBeGreaterThan(clickAt)
      // A missing fold is legitimate when the body stayed resident; a fold before retain is a probe-order fault.
      expect(observed.foldAt === 0 || observed.foldAt >= observed.retainAt).toBe(true)
      const foldBoundary = observed.foldAt === 0 ? observed.retainAt : observed.foldAt
      const commitBase = observed.releaseAt === 0 ? foldBoundary : observed.releaseAt
      const commitAt = sample.commitMs === null ? 0 : clickAt + sample.commitMs
      if (commitAt === 0) throw new Error('switch probe missed the commit')
      const segmentsMs = {
        retain: observed.retainAt - clickAt,
        fold: observed.foldAt === 0 ? null : observed.foldAt - observed.retainAt,
        release: observed.releaseAt === 0 ? null : observed.releaseAt - foldBoundary,
        commit: commitAt - commitBase,
        paint: clickAt + sample.e2eMs - commitAt,
      }
      collected.push(segmentsMs)
      console.log(JSON.stringify({
        benchmark: 'session-switch-browser/segments',
        sample: index,
        direction: sample.direction,
        ...segmentsMs,
        raw: sample,
      }))
    }
    const quantile = (values: number[], q: number): number | null => {
      if (values.length === 0) return null
      const sorted = values.toSorted((left, right) => left - right)
      return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * q))]!
    }
    const summarize = (key: 'retain' | 'fold' | 'release' | 'commit' | 'paint') => {
      const values = collected.map(sample => sample[key]).filter((value): value is number => value !== null)
      return { n: values.length, median: quantile(values, 0.5), p95: quantile(values, 0.95) }
    }
    console.log(JSON.stringify({
      benchmark: 'session-switch-browser/segments-summary',
      samples,
      keepAliveViews: KEEP_ALIVE_OVERLAY === undefined ? 1 : 2,
      retain: summarize('retain'),
      fold: summarize('fold'),
      release: summarize('release'),
      commit: summarize('commit'),
      paint: summarize('paint'),
    }))
  } finally {
    await browser.close()
  }
}, 300_000)

it('rejects a revisit switch beyond the recorded budget', () => {
  // Recorded per-direction medians across the three calibration runs named above.
  for (const recorded of [280.7, 283.9, 289.6, 297, 300, 312.5]) expectSwitchWithinBudget(recorded)
  expect(() => expectSwitchWithinBudget(SWITCH_BUDGET_MS + 1)).toThrow()
  expect(() => expectSwitchWithinBudget(SWITCH_BUDGET_MS + 1, SWITCH_BUDGET_MS)).toThrow()
  expect(SWITCH_BUDGET_MS).toBe(Math.ceil(EXPECTED_SWITCH_CI_MS * PERFORMANCE_BUDGET_HEADROOM))
  expect(SWITCH_BUDGET_MS).toBe(400)
})

it('cannot pass a switch that misses the target transcript', async () => {
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage()
    // The previous Session stays attached while the target body never receives a turn row.
    await page.setContent(`<div data-conversation-content data-conversation-session="benchmark-switch-a">
      <div data-chat-flow-key="9:turn-tail"></div><div data-composer-input contenteditable="true"></div></div>`)
    const target = SWITCH_SESSIONS[0]!
    await armSwitchProbe(page, target)
    await page.evaluate(() => {
      document.querySelector('[data-conversation-content]')?.insertAdjacentHTML('afterend',
        '<div data-conversation-content data-conversation-session="benchmark-switch-b"><div data-composer-input contenteditable="true"></div></div>')
      const row = document.createElement('div')
      row.setAttribute('data-row-key', 'session:benchmark-switch-a')
      row.textContent = 'switch'
      document.body.append(row)
      row.click()
    })
    await expect(page.waitForFunction(() => {
      const probe = Reflect.get(globalThis, '__dshSwitchProbe') as SwitchProbe | undefined
      return probe !== undefined && probe.paintAt > 0
    }, undefined, { timeout: 300 })).rejects.toThrow('Timeout')
  } finally {
    await browser.close()
  }
})

it('detects a switch that reveals a kept body', async () => {
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage()
    const target = SWITCH_SESSIONS[0]!
    const from = SWITCH_SESSIONS[1]!
    await page.setContent(`
      <div data-conversation-content data-conversation-session="${from.id}">
        <div data-chat-flow-key="9:turn-tail"></div>
        <div data-composer-input contenteditable="true"></div>
      </div>
      <div data-conversation-content data-conversation-session="${target.id}" style="display: none">
        <div data-chat-flow-key="9:turn-tail"></div>
        <div data-composer-input contenteditable="true"></div>
        <span id="switch-sentinel"></span>
      </div>
      <div data-row-key="session:${target.id}">switch</div>
    `)
    await page.evaluate(({ sentinel }) => {
      document.getElementById('switch-sentinel')!.textContent = sentinel
    }, { sentinel: target.sentinel })
    await armSwitchProbe(page, target)
    await page.evaluate(({ targetId, fromId }) => {
      const row = document.querySelector(`[data-row-key="session:${targetId}"]`) as HTMLElement
      row.click()
      const kept = document.querySelector(
        `[data-conversation-content][data-conversation-session="${targetId}"]`,
      ) as HTMLElement
      const current = document.querySelector(
        `[data-conversation-content][data-conversation-session="${fromId}"]`,
      ) as HTMLElement
      current.style.display = 'none'
      kept.style.display = ''
    }, { targetId: target.id, fromId: from.id })
    await page.waitForFunction(() => {
      const probe = Reflect.get(globalThis, '__dshSwitchProbe') as SwitchProbe | undefined
      return probe !== undefined && probe.paintAt > 0
    }, undefined, { timeout: 5_000 })
    const probe = await page.evaluate(() => Reflect.get(globalThis, '__dshSwitchProbe') as SwitchProbe)
    expect(probe.clickAt).toBeGreaterThan(0)
    expect(probe.commitAt).toBeGreaterThan(probe.clickAt)
    expect(probe.rowsAt).toBeGreaterThan(0)
    expect(probe.composerAt).toBeGreaterThan(0)
  } finally {
    await browser.close()
  }
})

it(`switches between two ${String(HISTORY_TURNS)}-turn Sessions within the budget`, async () => {
  if (webSnapshotMode() !== 'replay') throw new Error('browser benchmarks require keyless replay mode')
  const [first, second] = SWITCH_SESSIONS
  if (first === undefined || second === undefined) throw new Error('the lane needs two Sessions')
  const samples: SwitchSample[] = []
  for (let sample = 0; sample < SAMPLES; sample++) {
    const failures: unknown[] = []
    // The scaffold owns a private home, persistence root, and loopback listener for this sample.
    const scaffold = await launchWebScaffold(
      KEEP_ALIVE_OVERLAY === undefined ? undefined : { extraOverlayPath: KEEP_ALIVE_OVERLAY },
    )
    if (KEEP_ALIVE_OVERLAY !== undefined) {
      // The Host row's Config is not the client roster's synced Config; publish
      // the test-only value through the client module registry.
      scaffold.ctx.clientModules.overrideSyncedConfig('@deepseek-ai/dsh-client-ui-conversation', { keepAliveViews: 2 })
    }
    try {
      for (const session of SWITCH_SESSIONS) await seedSession(scaffold, syntheticHistory(session), session.id)
      const browser: Browser = await chromium.launch({ headless: true })
      try {
        const page = await newEnglishPage(browser, VIEWPORT_HEIGHT)
        const consoleWatch = watchConsole(page)
        page.setDefaultTimeout(60_000)
        await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
        await page.waitForSelector('[class*="frame"]')
        await openWorkspaceGroup(page, first)
        // Visit both Sessions first, so every measured switch is the revisit path a reader takes.
        for (const session of SWITCH_SESSIONS) {
          await page.locator(sessionRow(session)).click()
          await waitForSessionShown(page, session)
        }
        if (KEEP_ALIVE_OVERLAY !== undefined) {
          // The residency publishes one render after the main-view body, so the
          // second body arrives asynchronously; wait for the settled count.
          await page.waitForFunction(
            selector => document.querySelectorAll(selector).length === 2,
            BODY,
            { timeout: 10_000 },
          )
        }
        // The warm-up ends on the second Session; measure back to the first and forward again.
        for (const [index, target] of [first, second].entries()) {
          const from = index === 0 ? second : first
          const result = await measureSwitch(page, target, from)
          samples.push(result)
          console.log(JSON.stringify({ benchmark: 'session-switch-browser/sample', sample, ...result }))
        }
        expect(consoleWatch.pageErrors).toEqual([])
      } catch (error) { failures.push(error) } finally {
        await browser.close().catch((error: unknown) => failures.push(error))
      }
    } catch (error) { failures.push(error) } finally {
      await scaffold.close().catch((error: unknown) => failures.push(error))
    }
    if (failures.length > 0) throw new AggregateError(failures, 'browser benchmark failed')
  }
  const toFirst = median(samples.filter(sample => sample.direction === first.id).map(sample => sample.e2eMs))
  const toSecond = median(samples.filter(sample => sample.direction === second.id).map(sample => sample.e2eMs))
  const aggregate = { toFirst, toSecond }
  const budgets = { toFirst: SWITCH_BUDGET_MS, toSecond: SWITCH_BUDGET_MS }
  console.log(JSON.stringify({ benchmark: 'session-switch-browser/median', turns: HISTORY_TURNS, samples, aggregate, expectedCiMs: EXPECTED_SWITCH_CI_MS, budgets }))
  recordTimings(CASE, {
    toFirstSession: { ms: toFirst, ioShare: IO_SHARE },
    toSecondSession: { ms: toSecond, ioShare: IO_SHARE },
  }, { toFirstSession: budgets.toFirst, toSecondSession: budgets.toSecond })
  for (const value of [toFirst, toSecond]) expectSwitchWithinBudget(value)
})
