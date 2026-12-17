/// <reference lib="es2024.promise" />
import type { CDPSession, ElectronApplication, Page } from '@stablyai/playwright-test'
import { closeSync, openSync, writeSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { expect } from './quirky-app'

type PaintObservation = { matchedAt: number; observedAt: number }

export async function observePaintedText(
  page: Page,
  selector: string,
  text: string,
  timeout: number
): Promise<PaintObservation> {
  // Keep the polling predicate synchronous: Playwright can accept a pending Promise as truthy.
  const handle = await page
    .waitForFunction(
      ({ selector, text }) => {
        let match: Element | undefined
        for (const node of document.querySelectorAll(selector)) {
          if (
            node.textContent?.trim() !== text ||
            node.getClientRects().length === 0 ||
            getComputedStyle(node).visibility !== 'visible'
          ) {
            continue
          }
          if (match) {
            return undefined
          }
          match = node
        }
        return match
      },
      { selector, text },
      { timeout }
    )
    .catch((cause) => {
      throw new Error(`Did not reach one visible "${text}" at ${selector}`, { cause })
    })

  const matchedAt = performance.now()
  try {
    const stable = await handle.evaluate(
      async (node, { selector, text }) => {
        for (let frame = 0; frame < 2; frame++) {
          const { promise, resolve } = Promise.withResolvers<void>()
          requestAnimationFrame(() => resolve())
          await promise
          if (
            !node?.isConnected ||
            !node.matches(selector) ||
            node.textContent?.trim() !== text ||
            node.getClientRects().length === 0 ||
            getComputedStyle(node).visibility !== 'visible'
          ) {
            return false
          }
        }
        return true
      },
      { selector, text }
    )
    const observedAt = performance.now()
    expect(stable, `"${text}" must stay on the same visible element across two frames`).toBe(true)
    return { matchedAt, observedAt }
  } finally {
    await handle.dispose()
  }
}

export async function measureWatchedSave(
  marker: string,
  observation: Promise<PaintObservation>,
  write: Promise<number>
): Promise<PaintObservation & { writeAt: number }> {
  const [{ matchedAt, observedAt }, writeAt] = await Promise.all([observation, write])
  // Check the initial match, not just the later paint timestamp: the frame wait could hide a
  // marker that was already visible before the save.
  expect(matchedAt, `${marker} appeared before its file write completed`).toBeGreaterThanOrEqual(
    writeAt
  )
  return { writeAt, matchedAt, observedAt }
}

type RuntimeStats = {
  active: number
  families: number
  updates: number
  scripts: number
  retained: number
  styles: number
  storeSubscriptions: number | null
}

export type ResourceSample = {
  runtime: RuntimeStats
  dom: { documents: number; nodes: number; jsEventListeners: number }
  workers: string[]
}

async function runtimeStats(page: Page): Promise<RuntimeStats> {
  return page.evaluate(() => {
    const runtime: unknown = Reflect.get(globalThis, '__quirkyLocalModules')
    if (
      !runtime ||
      typeof runtime !== 'object' ||
      !('stats' in runtime) ||
      typeof runtime.stats !== 'function'
    ) {
      throw new Error('Packaged local development renderer did not expose resource statistics')
    }
    const stats: {
      active: number
      families: number
      updates: number
      scripts: number
      retained: number
      storeSubscriptions: number | null
    } = runtime.stats()
    return {
      ...stats,
      styles: document.styleSheets.length + document.adoptedStyleSheets.length
    }
  })
}

export async function sampleResources(page: Page, cdp: CDPSession): Promise<ResourceSample> {
  const [runtime, dom] = await Promise.all([runtimeStats(page), cdp.send('Memory.getDOMCounters')])
  return { runtime, dom, workers: page.workers().map((worker) => worker.url()) }
}

export async function sampleMemory(
  page: Page,
  app: ElectronApplication,
  cdp: CDPSession,
  swap: number | string
) {
  // Idle before every forced-GC sample; this also drains transient script-loader bookkeeping.
  await delay(250)
  await cdp.send('HeapProfiler.collectGarbage')
  const [heap, processes, resources] = await Promise.all([
    cdp.send('Runtime.getHeapUsage'),
    app.evaluate(({ app }) => app.getAppMetrics()),
    sampleResources(page, cdp)
  ])
  return {
    swap,
    heap,
    // The installed compiler is a worker thread; its process RSS is included in app metrics.
    processes,
    ...resources,
    driverAndHarness: process.memoryUsage()
  }
}

export async function snapshotHeap(cdp: CDPSession, path: string): Promise<void> {
  const fd = openSync(path, 'w')
  const onChunk = ({ chunk }: { chunk: string }): void => {
    writeSync(fd, chunk)
  }
  cdp.on('HeapProfiler.addHeapSnapshotChunk', onChunk)
  try {
    await cdp.send('HeapProfiler.takeHeapSnapshot')
  } finally {
    cdp.off('HeapProfiler.addHeapSnapshotChunk', onChunk)
    closeSync(fd)
  }
}
