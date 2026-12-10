import type { WebContents } from 'electron'
import { waitForPromiseWithSignal, throwIfSignalAborted } from '../../shared/abort-signal-reason'
import { withTimeout } from '../../shared/promise-timeout-fallback'

export type OffscreenPage = Pick<WebContents, 'isDestroyed'> & { isOffscreen?: () => boolean }

const registeredPages = new WeakSet<OffscreenPage>()
export const OFFSCREEN_CAPTURE_SETTLE_MS = 4_000
const VIEWPORT_HOLD_MS = 5_000

type Gate = {
  captures: Set<Promise<void>>
  nativeCapture: Promise<void> | null
  viewport: Promise<void> | null
}
const gates = new WeakMap<OffscreenPage, Gate>()

export function markOffscreenBrowserGuest(page: OffscreenPage): void {
  registeredPages.add(page)
}

export function isOffscreenBrowserGuest(page: OffscreenPage): boolean {
  return !page.isDestroyed() && (registeredPages.has(page) || page.isOffscreen?.() === true)
}

function gateFor(page: OffscreenPage): Gate {
  let gate = gates.get(page)
  if (!gate) {
    gate = { captures: new Set(), nativeCapture: null, viewport: null }
    gates.set(page, gate)
  }
  return gate
}

function boundedSettlement(pending: Promise<unknown>, limit: number): Promise<void> {
  return withTimeout(
    pending.then(
      () => {},
      () => {}
    ),
    limit,
    undefined
  )
}

export async function captureOffscreenPage<T>(
  page: OffscreenPage,
  capture: () => Promise<T>,
  options: { native?: boolean; signal?: AbortSignal } = {}
): Promise<T> {
  const { native, signal } = options
  throwIfSignalAborted(signal)
  if (!isOffscreenBrowserGuest(page)) {
    return capture()
  }
  const gate = gateFor(page)
  for (
    let pending = gate.viewport ?? (native ? gate.nativeCapture : null);
    pending;
    pending = gate.viewport ?? (native ? gate.nativeCapture : null)
  ) {
    await waitForPromiseWithSignal(pending, signal)
  }
  throwIfSignalAborted(signal)
  if (page.isDestroyed()) {
    throw new Error('Browser page closed before capture.')
  }
  const result = capture()
  const held = boundedSettlement(result, OFFSCREEN_CAPTURE_SETTLE_MS)
  gate.captures.add(held)
  if (native) {
    gate.nativeCapture = held
  }
  void held.then(() => {
    gate.captures.delete(held)
    if (gate.nativeCapture === held) {
      gate.nativeCapture = null
    }
  })
  return result
}

export async function changeOffscreenPageViewport<T>(
  page: OffscreenPage,
  change: () => Promise<T>
): Promise<T> {
  if (!isOffscreenBrowserGuest(page)) {
    return change()
  }
  const gate = gateFor(page)
  while (gate.viewport) {
    await gate.viewport
  }
  const priorCaptures = gate.captures.size > 0 ? Promise.all(gate.captures) : null
  const result = Promise.resolve(priorCaptures).then(change)
  const held = boundedSettlement(result, OFFSCREEN_CAPTURE_SETTLE_MS + VIEWPORT_HOLD_MS)
  gate.viewport = held
  void held.then(() => {
    if (gate.viewport === held) {
      gate.viewport = null
    }
  })
  return result
}
