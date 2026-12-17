import type { CDPSession, ElectronApplication, Page } from '@stablyai/playwright-test'
import { closeSync, openSync, writeSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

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
