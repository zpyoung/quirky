// Display-only mirror of main's agent activity; main decides which pages agents drive.
import { useSyncExternalStore } from 'react'
import type {
  BrowserAgentCursorEvent,
  BrowserAgentPointerPoint
} from '../../../../../shared/browser-agent-activity-contract'
import type { DesktopBrowserBridgeController } from '../../../../../shared/desktop-browser-bridge-host-control-contract'

/** A mounted page draws the cursor and glow; `show` says whether it will report the arrival. */
type BrowserAgentCursorSink = {
  show: (event: BrowserAgentCursorEvent) => boolean
  setActive: (active: boolean) => void
}

/** The page an agent in a worktree last drove; `revision` orders it against other activity. */
type BrowserAgentActivityMark = { pageId: string; revision: number }

const activePageIds = new Set<string>()
const controllerByPageId = new Map<string, DesktopBrowserBridgeController>()
const lastActivityByWorktree = new Map<string, BrowserAgentActivityMark>()
const lastCursorByPage = new Map<string, BrowserAgentCursorEvent>()
const sinksByPage = new Map<string, BrowserAgentCursorSink>()
const listeners = new Set<() => void>()
let revision = 0

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function setBrowserAgentPageActive(
  browserPageId: string,
  active: boolean,
  worktreeId: string | null,
  controller?: DesktopBrowserBridgeController
): void {
  const existingController = controllerByPageId.get(browserPageId)
  if (active && controller) {
    if (
      existingController?.targetId !== controller.targetId ||
      existingController.hostLabel !== controller.hostLabel
    ) {
      controllerByPageId.set(browserPageId, controller)
    }
  } else if (existingController) {
    controllerByPageId.delete(browserPageId)
  }
  if (active) {
    revision += 1
    activePageIds.add(browserPageId)
    if (worktreeId) {
      lastActivityByWorktree.set(worktreeId, { pageId: browserPageId, revision })
    }
  } else {
    activePageIds.delete(browserPageId)
    lastCursorByPage.delete(browserPageId)
  }
  sinksByPage.get(browserPageId)?.setActive(active)
  notify()
}

export function mirrorBrowserAgentPageActive(
  browserPageId: string,
  active: boolean,
  worktreeId: string
): void {
  if (activePageIds.has(browserPageId) !== active) {
    setBrowserAgentPageActive(browserPageId, active, worktreeId)
  }
}

export function createStreamedBrowserAgentCursor(
  getPageId: () => string
): (point: BrowserAgentPointerPoint | null) => void {
  let sequence = 0
  return (point) => {
    const browserPageId = getPageId()
    if (!point) {
      lastCursorByPage.delete(browserPageId)
      sinksByPage.get(browserPageId)?.setActive(false)
      return
    }
    if (
      !Number.isFinite(point.x) ||
      !Number.isFinite(point.y) ||
      !Number.isFinite(point.viewportWidth) ||
      !Number.isFinite(point.viewportHeight) ||
      point.viewportWidth <= 0 ||
      point.viewportHeight <= 0
    ) {
      return
    }
    showBrowserAgentCursor({ ...point, browserPageId, sequence: ++sequence, awaitsArrival: false })
  }
}

export function useBrowserAgentController(
  pageIds: readonly (string | null | undefined)[]
): DesktopBrowserBridgeController | null {
  const read = (): DesktopBrowserBridgeController | null => {
    for (const id of pageIds) {
      const controller = id ? controllerByPageId.get(id) : undefined
      if (controller) {
        return controller
      }
    }
    return null
  }
  return useSyncExternalStore(subscribe, read, read)
}

/** Answers whether a mounted, visible page took the cursor; false means nobody will see it. */
export function showBrowserAgentCursor(event: BrowserAgentCursorEvent): boolean {
  lastCursorByPage.set(event.browserPageId, event)
  return sinksByPage.get(event.browserPageId)?.show(event) ?? false
}

/** Registers the page's agent layer, lit if an agent drives the page, cursor where it last acted. */
export function attachBrowserAgentCursorSink(
  browserPageId: string,
  sink: BrowserAgentCursorSink
): () => void {
  sinksByPage.set(browserPageId, sink)
  const active = activePageIds.has(browserPageId)
  sink.setActive(active)
  const last = lastCursorByPage.get(browserPageId)
  if (last && active) {
    sink.show({ ...last, press: false, awaitsArrival: false })
  }
  return () => {
    if (sinksByPage.get(browserPageId) === sink) {
      sinksByPage.delete(browserPageId)
    }
  }
}

/** Activity that arrives later than this revision happened after the caller looked. */
export function getBrowserAgentActivityRevision(): number {
  return revision
}

export function useBrowserAgentDrivesAnyPage(
  browserPageIds: readonly (string | null | undefined)[]
): boolean {
  const drives = (): boolean => browserPageIds.some((id) => id != null && activePageIds.has(id))
  return useSyncExternalStore(subscribe, drives, drives)
}

/** What an agent in this worktree drove most recently, while this window has been open. */
export function useLastBrowserAgentActivity(
  worktreeId: string | null
): BrowserAgentActivityMark | null {
  const read = (): BrowserAgentActivityMark | null =>
    worktreeId ? (lastActivityByWorktree.get(worktreeId) ?? null) : null
  return useSyncExternalStore(subscribe, read, read)
}
