import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setBrowserGuestSemanticVisibility } from './browser-guest-visibility-state'
import { reportBrowserSessionWebRequest } from './browser-session-web-request-observer'
import {
  BROWSER_LOAD_STALL_AFTER_MS,
  installBrowserNavigationStallWatchdog
} from './browser-navigation-stall-watchdog'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

type FakeGuest = EventEmitter & {
  id: number
  session: Electron.Session
  url: string
  loadingMainFrame: boolean
}

function fakeGuest(id: number, session: Electron.Session, url = 'about:blank'): FakeGuest {
  const guest = Object.assign(new EventEmitter(), {
    id,
    session,
    url,
    loadingMainFrame: true,
    getURL() {
      return guest.url
    },
    isDestroyed: () => false,
    isLoadingMainFrame() {
      return guest.loadingMainFrame
    }
  })
  return guest
}

function watch(guest: FakeGuest): { reports: unknown[]; dispose: () => void } {
  const reports: unknown[] = []
  const dispose = installBrowserNavigationStallWatchdog(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: emitter with every WebContents member the watchdog reads.
    guest as unknown as Electron.WebContents,
    (stall) => reports.push(stall)
  )
  return { reports, dispose }
}

function navigate(
  guest: FakeGuest,
  requestId: number,
  url: string,
  stage: 'none' | 'held' | 'sent' = 'held'
): void {
  guest.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false })
  if (stage === 'none') {
    return
  }
  const details = {
    id: requestId,
    url,
    webContentsId: guest.id,
    resourceType: 'mainFrame'
  }
  reportBrowserSessionWebRequest(guest.session, 'onBeforeRequest', details)
  if (stage === 'sent') {
    reportBrowserSessionWebRequest(guest.session, 'onBeforeSendHeaders', details)
  }
}

it('reports the stalled phase, follows redirects, and counts hidden same-origin pages', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watchdog only compares session identity.
  const session = {} as Electron.Session
  const background = fakeGuest(40, session, 'http://localhost:3000/other')
  const guest = fakeGuest(41, session)
  const bgWatch = watch(background)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: visibility state keys on WebContents identity.
  setBrowserGuestSemanticVisibility(background as unknown as Electron.WebContents, false)
  const { reports, dispose } = watch(guest)

  navigate(guest, 1, 'http://localhost:3000/dashboard', 'sent')
  vi.advanceTimersByTime(BROWSER_LOAD_STALL_AFTER_MS)
  expect(reports).toEqual([{ phase: 'sent', host: 'localhost:3000', hiddenSameOriginPages: 1 }])

  guest.emit('did-redirect-navigation', {
    url: 'https://login.example.test/auth',
    isMainFrame: true
  })
  expect(reports.at(-1)).toEqual({
    phase: 'sent',
    host: 'login.example.test',
    hiddenSameOriginPages: 0
  })

  guest.url = 'https://login.example.test/auth'
  guest.emit('did-navigate')
  expect(reports.at(-1)).toBeNull()

  dispose()
  bgWatch.dispose()
})

it('keeps watching a newer load when a replaced navigation reports ERR_ABORTED', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watchdog only compares session identity.
  const session = {} as Electron.Session
  const guest = fakeGuest(42, session)
  const { reports, dispose } = watch(guest)

  navigate(guest, 1, 'http://first.test/a', 'held')
  navigate(guest, 2, 'http://second.test/b', 'held')
  guest.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'http://first.test/a', true)
  vi.advanceTimersByTime(BROWSER_LOAD_STALL_AFTER_MS)

  expect(reports).toEqual([{ phase: 'held', host: 'second.test', hiddenSameOriginPages: 0 }])
  dispose()
})

it('ends a stalled load at its error page while an iframe keeps the page loading', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watchdog only compares session identity.
  const session = {} as Electron.Session
  const guest = fakeGuest(43, session)
  const { reports, dispose } = watch(guest)

  navigate(guest, 1, 'http://down.test/', 'held')
  vi.advanceTimersByTime(BROWSER_LOAD_STALL_AFTER_MS)
  expect(reports).toEqual([{ phase: 'held', host: 'down.test', hiddenSameOriginPages: 0 }])

  guest.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'http://down.test/', true)
  expect(reports.at(-1)).toBeNull()
  dispose()
})
