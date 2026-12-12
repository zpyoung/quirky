import { EventEmitter } from 'node:events'
import { beforeEach, expect, it, vi } from 'vitest'
import { BROWSER_GUEST_PAGE_VISIBILITY_CHANNEL } from '../../shared/browser-guest-page-visibility'
import {
  BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL,
  BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL
} from '../../shared/browser-passkey-request'
import {
  BROWSER_AGENT_LEAD_CHANNEL,
  BROWSER_AGENT_LEAD_QUERY_CHANNEL,
  BROWSER_PRINT_REFUSED_CHANNEL,
  BROWSER_PRINTS_HERE_CHANNEL
} from '../../shared/browser-print-dialog'
import { listenForBrowserGuestPageVisibility } from './browser-guest-page-visibility'
import {
  cancelBrowserPasskeyFallbackRequest,
  cancelBrowserPasskeyRequests,
  getBrowserPasskeyFallbackRequest,
  getBrowserPasskeyRequest,
  listenForBrowserPasskeyRequests
} from './browser-passkey-requests'
import { listenForBrowserPrintDialogs } from './browser-print-dialog'

const mocks = vi.hoisted(() => ({
  listeners: new Map<string, (...args: unknown[]) => void>(),
  printRefusal: vi.fn(),
  leadingGuestId: 2
}))

vi.mock('electron', () => ({
  ipcMain: {
    on: (channel: string, handler: (...args: unknown[]) => void) =>
      mocks.listeners.set(channel, handler)
  },
  webContents: {},
  webFrameMain: {}
}))
vi.mock('./browser-manager', () => ({
  browserManager: {
    isAgentLedGuest: (id: number) => id === mocks.leadingGuestId,
    isListedAsServerPage: (id: number) => id === mocks.leadingGuestId,
    reportHeldPrint: mocks.printRefusal,
    setAgentLeadListener: vi.fn()
  }
}))

function frame(origin: string, frameTreeNodeId: number) {
  return {
    frameTreeNodeId,
    origin,
    detached: false,
    isDestroyed: () => false,
    send: vi.fn(),
    _sendInternal: vi.fn()
  }
}

function guest(id: number) {
  const mainFrame = frame(`https://page-${id}.test`, id)
  const sender = Object.assign(new EventEmitter(), {
    id,
    getType: () => 'webview',
    mainFrame,
    _sendInternal: vi.fn()
  })
  return { sender, senderFrame: mainFrame, reply: vi.fn() }
}

type FrameEvent = Pick<ReturnType<typeof guest>, 'sender' | 'reply'> & {
  senderFrame: object | null
}

function emit(channel: string, event: FrameEvent, ...args: unknown[]): void {
  const listener = mocks.listeners.get(channel)
  if (!listener) {
    throw new Error(`Missing ${channel} listener`)
  }
  listener(event, ...args)
}

beforeEach(() => {
  mocks.listeners.clear()
  mocks.printRefusal.mockClear()
  listenForBrowserGuestPageVisibility()
  listenForBrowserPasskeyRequests()
  listenForBrowserPrintDialogs()
})

it('does not select another guest from arguments to visibility and passkey reports', () => {
  const a = guest(1)
  const b = guest(2)
  try {
    emit(BROWSER_GUEST_PAGE_VISIBILITY_CHANNEL, b, 'visible')
    emit(BROWSER_GUEST_PAGE_VISIBILITY_CHANNEL, a, 'hidden', b.sender.id)
    expect(a.senderFrame._sendInternal).toHaveBeenLastCalledWith(
      'GUEST_INSTANCE_VISIBILITY_CHANGE',
      'hidden'
    )
    expect(b.senderFrame._sendInternal.mock.calls).toEqual([
      ['GUEST_INSTANCE_VISIBILITY_CHANGE', 'visible']
    ])

    emit(BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL, a, true, b.sender.id)
    expect(getBrowserPasskeyRequest(a.sender.id)?.origin).toBe(a.senderFrame.origin)
    expect(getBrowserPasskeyRequest(b.sender.id)).toBeUndefined()
    expect(cancelBrowserPasskeyRequests(a.sender.id)).toBe(true)
    expect(a.senderFrame.send.mock.calls).toEqual([[BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL]])
    expect(b.senderFrame.send).not.toHaveBeenCalled()

    const oldRequest = getBrowserPasskeyFallbackRequest(a.sender.id)
    if (!oldRequest) {
      throw new Error('Expected a pending fallback')
    }
    emit(BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL, a, false)
    emit(BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL, a, true)
    const newRequest = getBrowserPasskeyFallbackRequest(a.sender.id)
    if (!newRequest) {
      throw new Error('Expected the new fallback')
    }
    expect(cancelBrowserPasskeyFallbackRequest(a.sender.id, oldRequest.requestId)).toBe(false)
    expect(a.senderFrame.send).toHaveBeenCalledOnce()
    expect(cancelBrowserPasskeyFallbackRequest(a.sender.id, newRequest.requestId)).toBe(true)
  } finally {
    a.sender.emit('destroyed')
    b.sender.emit('destroyed')
  }
})

it('attributes print refusals and agent-lead replies to the sending guest and frame', () => {
  const a = guest(1)
  const b = guest(2)
  emit(BROWSER_PRINT_REFUSED_CHANNEL, a, b.sender.id, b.senderFrame)
  expect(mocks.printRefusal.mock.calls).toEqual([[a.sender.id, a.senderFrame]])

  emit(BROWSER_AGENT_LEAD_QUERY_CHANNEL, a, b.sender.id)
  expect(a.reply.mock.calls).toEqual([
    [BROWSER_AGENT_LEAD_CHANNEL, false],
    [BROWSER_PRINTS_HERE_CHANNEL, true]
  ])
  expect(b.reply).not.toHaveBeenCalled()
})

it('passes no frame on for a print refusal that arrives without one', () => {
  const a = guest(1)
  emit(BROWSER_PRINT_REFUSED_CHANNEL, { ...a, senderFrame: null })
  expect(mocks.printRefusal.mock.calls).toEqual([[a.sender.id, null]])
})

it('ignores visibility reports that are not from a live guest frame', () => {
  const notGuest = guest(10)
  Object.assign(notGuest.sender, { getType: () => 'window' })
  const detached = guest(11)
  detached.senderFrame.detached = true
  const live = guest(12)

  emit(BROWSER_GUEST_PAGE_VISIBILITY_CHANNEL, notGuest, 'visible')
  emit(BROWSER_GUEST_PAGE_VISIBILITY_CHANNEL, detached, 'visible')
  emit(BROWSER_GUEST_PAGE_VISIBILITY_CHANNEL, live, 'sideways')
  emit(BROWSER_GUEST_PAGE_VISIBILITY_CHANNEL, { ...live, senderFrame: null }, 'visible')

  for (const reporter of [notGuest, detached, live]) {
    expect(reporter.senderFrame._sendInternal).not.toHaveBeenCalled()
    expect(reporter.sender._sendInternal).not.toHaveBeenCalled()
  }
})

it('sends a subframe’s visibility to that subframe only', () => {
  const page = guest(13)
  const child = frame('https://child.test', 99)

  emit(BROWSER_GUEST_PAGE_VISIBILITY_CHANNEL, { ...page, senderFrame: child }, 'hidden')

  expect(child._sendInternal.mock.calls).toEqual([['GUEST_INSTANCE_VISIBILITY_CHANGE', 'hidden']])
  expect(page.senderFrame._sendInternal).not.toHaveBeenCalled()
  expect(page.sender._sendInternal).not.toHaveBeenCalled()
})

it('keeps a pending passkey request when a stale, unbound or malformed report says it settled', () => {
  const a = guest(20)
  const unbound = guest(21)
  const stale = frame(a.senderFrame.origin, a.senderFrame.frameTreeNodeId)
  try {
    emit(BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL, a, true)
    const request = getBrowserPasskeyFallbackRequest(a.sender.id)
    expect(request?.origin).toBe(a.senderFrame.origin)

    emit(BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL, { ...a, senderFrame: stale }, false)
    emit(BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL, { ...a, senderFrame: null }, false)
    emit(BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL, a, 'false')
    emit(BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL, unbound, false)

    expect(getBrowserPasskeyFallbackRequest(a.sender.id)).toEqual(request)
    expect(getBrowserPasskeyRequest(unbound.sender.id)).toBeUndefined()

    a.senderFrame.detached = true
    expect(getBrowserPasskeyRequest(a.sender.id)).toBeUndefined()
  } finally {
    a.sender.emit('destroyed')
    unbound.sender.emit('destroyed')
  }
})
