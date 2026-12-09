import { browserManager } from './browser-manager'
import { subscribeToGrabDocumentEnd } from './browser-grab-session-controller'
import type { GrabActionKey } from './browser-guest-grab-shortcuts'
import {
  BROWSER_GRAB_CLEAN_HOST_BUDGET_MS,
  type BrowserCleanPageCapture
} from '../../shared/browser-grab-clean-capture'
import { waitForPromiseWithSignal } from '../../shared/abort-signal-reason'
import type {
  BrowserGrabCancelReason,
  BrowserGrabRect,
  BrowserGrabResult,
  BrowserGrabScreenshot,
  BrowserSetGrabModeResult
} from '../../shared/browser-grab-types'

type GrabOwner = number | 'runtime'
type ResolveGuest = () => Electron.WebContents | null

type GrabRequestOptions = {
  requestId?: string
  owner: GrabOwner
  paletteKeys?: boolean
  signal?: AbortSignal
  onShortcut?: (key: GrabActionKey) => void
}

type GrabRequest = {
  owner: GrabOwner
  id?: string
  guest: Electron.WebContents | null
  abort: AbortController
  dispose: () => void
}

const requests = new Map<string, GrabRequest>()
const operations = new WeakMap<Electron.WebContents, Promise<void>>()

function queueGrabOperation<T>(guest: Electron.WebContents, run: () => Promise<T>): Promise<T> {
  const result = (operations.get(guest) ?? Promise.resolve()).then(run)
  const completion = result.then(
    () => {},
    () => {}
  )
  operations.set(guest, completion)
  return result.finally(() => {
    if (operations.get(guest) === completion) {
      operations.delete(guest)
    }
  })
}

function endRequest(page: string, request: GrabRequest, reason?: BrowserGrabCancelReason): void {
  if (requests.get(page) !== request) {
    return
  }
  requests.delete(page)
  request.abort.abort()
  request.dispose()
  if (reason && request.guest) {
    browserManager.cancelGrabOp(page, reason)
  }
}

export function resetGrabModeState(): void {
  for (const [page, request] of requests) {
    endRequest(page, request, 'evicted')
  }
}

export function disposeGrabModeStateForPage(page: string): void {
  const request = requests.get(page)
  if (request) {
    endRequest(page, request, 'evicted')
  }
}

type SetModeOptions = GrabRequestOptions & {
  waitForGuest?: (signal: AbortSignal) => Promise<void>
  afterClean?: (
    guest: Electron.WebContents,
    isCurrent: () => boolean,
    signal: AbortSignal
  ) => Promise<boolean>
}

export async function setBrowserGrabMode(
  browserPageId: string,
  enabled: boolean,
  resolveGuest: ResolveGuest,
  options: SetModeOptions
): Promise<BrowserSetGrabModeResult> {
  const { owner, requestId, signal, paletteKeys, onShortcut, waitForGuest, afterClean } = options
  const previous = requests.get(browserPageId)
  let guest = resolveGuest()
  if (previous && !guest && previous.owner !== owner) {
    return { ok: false, reason: 'not-authorized' }
  }
  if (
    !enabled &&
    !afterClean &&
    previous &&
    (previous.owner !== owner || previous.id !== requestId)
  ) {
    return { ok: true, clean: false }
  }
  if (signal?.aborted) {
    return { ok: false, reason: 'not-ready' }
  }
  if (previous) {
    endRequest(browserPageId, previous, 'user')
  }

  const request: GrabRequest = {
    owner,
    id: requestId,
    guest: null,
    abort: new AbortController(),
    dispose: () => {}
  }
  requests.set(browserPageId, request)
  const isCurrent = (): boolean =>
    requests.get(browserPageId) === request && !request.abort.signal.aborted
  const abort = (): void => endRequest(browserPageId, request, 'user')
  const superseded = (): BrowserSetGrabModeResult =>
    requestId === undefined ? { ok: true } : { ok: false, reason: 'not-ready' }
  signal?.addEventListener('abort', abort, { once: true })
  let keepPicker = false
  try {
    if (!guest && enabled && waitForGuest) {
      await waitForGuest(request.abort.signal)
      if (!isCurrent()) {
        return superseded()
      }
      guest = resolveGuest()
    }
    if (!guest) {
      return enabled ? { ok: false, reason: 'not-ready' } : { ok: true }
    }
    const boundGuest = guest
    request.guest = boundGuest
    request.dispose = subscribeToGrabDocumentEnd(boundGuest, (reason) =>
      endRequest(browserPageId, request, reason)
    )
    const canRun = (): boolean =>
      isCurrent() && resolveGuest() === boundGuest && !boundGuest.isDestroyed()
    return await queueGrabOperation<BrowserSetGrabModeResult>(boundGuest, async () => {
      if (!canRun()) {
        return superseded()
      }
      const success = await browserManager.setGrabMode(browserPageId, enabled, boundGuest, {
        scoped: requestId !== undefined,
        paletteKeys: paletteKeys ?? requestId !== undefined,
        onShortcut,
        onRetired: () => endRequest(browserPageId, request)
      })
      if (!canRun()) {
        return superseded()
      }
      if (!success) {
        return { ok: false, reason: 'injection-failed' }
      }
      if (enabled) {
        keepPicker = true
        return { ok: true }
      }
      if (
        afterClean &&
        (!(await afterClean(boundGuest, canRun, request.abort.signal)) || !canRun())
      ) {
        return superseded()
      }
      return requestId === undefined ? { ok: true } : { ok: true, clean: true }
    })
  } finally {
    signal?.removeEventListener('abort', abort)
    if (!keepPicker) {
      endRequest(browserPageId, request, 'user')
    }
  }
}

export function cancelBrowserGrabMode(
  page: string,
  resolveGuest: ResolveGuest,
  requestId: string | undefined,
  owner: GrabOwner
): boolean {
  const request = requests.get(page)
  if (request) {
    if (request.owner !== owner || request.id !== requestId) {
      return false
    }
    endRequest(page, request, 'user')
    return true
  }
  if (requestId !== undefined || !resolveGuest()) {
    return false
  }
  browserManager.cancelGrabOp(page, 'user')
  return true
}

export async function awaitBrowserGrabSelection(
  page: string,
  opId: string,
  guest: Electron.WebContents,
  options: Pick<GrabRequestOptions, 'requestId' | 'owner' | 'signal'>
): Promise<BrowserGrabResult> {
  const current = requests.get(page)
  if (options.requestId !== undefined || current !== undefined) {
    if (
      !current ||
      current.owner !== options.owner ||
      current.id !== options.requestId ||
      current.guest !== guest ||
      !browserManager.hasGrabPicker(page, guest)
    ) {
      return { opId, kind: 'cancelled', reason: 'navigation' }
    }
  }
  return browserManager.awaitGrabSelection(page, opId, guest, options.signal)
}

export async function captureCleanBrowserPage(
  page: string,
  guestResolver: ResolveGuest | Promise<ResolveGuest>,
  options: GrabRequestOptions & { requestId: string; maxDataUrlLength?: number }
): Promise<BrowserCleanPageCapture | null> {
  const budget = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, budget.signal]) : budget.signal
  const deadline = Date.now() + BROWSER_GRAB_CLEAN_HOST_BUDGET_MS
  const beforeDeadline = (): boolean => !signal.aborted && Date.now() < deadline
  const timer = setTimeout(() => budget.abort(), BROWSER_GRAB_CLEAN_HOST_BUDGET_MS)
  try {
    const resolveGuest =
      typeof guestResolver === 'function'
        ? guestResolver
        : await waitForPromiseWithSignal(guestResolver, signal)
    if (!beforeDeadline()) {
      return null
    }
    let capture: BrowserCleanPageCapture | null = null
    const captureMode = setBrowserGrabMode(
      page,
      false,
      () => (beforeDeadline() ? resolveGuest() : null),
      {
        ...options,
        signal,
        afterClean: async (guest, isCurrent, captureSignal) => {
          capture = await browserManager.captureCleanPage(
            guest,
            isCurrent,
            captureSignal,
            options.maxDataUrlLength
          )
          return capture !== null
        }
      }
    )
    // The caller can leave at the deadline while the guest still serializes teardown and restoration.
    const result = await waitForPromiseWithSignal(captureMode, signal)
    return result.ok && result.clean === true && beforeDeadline() ? capture : null
  } catch (error) {
    if (signal.aborted) {
      return null
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export async function captureBrowserGrabSelection(
  page: string,
  rect: BrowserGrabRect,
  guest: Electron.WebContents,
  resolveGuest: ResolveGuest,
  selectionId?: string
): Promise<BrowserGrabScreenshot | null> {
  let sameDocument = true
  const stop = subscribeToGrabDocumentEnd(guest, () => {
    sameDocument = false
  })
  try {
    return await queueGrabOperation(guest, async () => {
      if (!sameDocument || resolveGuest() !== guest) {
        return null
      }
      const capture = await browserManager.captureSelectionScreenshot(
        page,
        rect,
        guest,
        selectionId
      )
      return sameDocument && resolveGuest() === guest ? capture : null
    })
  } finally {
    stop()
  }
}
