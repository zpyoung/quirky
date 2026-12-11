import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BROWSER_EXTENSION_TAB_LAYOUT_CHANNEL,
  BROWSER_EXTENSION_TAB_MUTATION_ADMIT_CHANNEL,
  BROWSER_EXTENSION_TAB_MUTATION_REPLY_CHANNEL,
  type BrowserExtensionTabMutation
} from '../../../../shared/browser-extension-tab-layout'

const mocks = vi.hoisted(() => ({
  events: new Map<
    string,
    (
      event: { sender: Electron.WebContents; senderFrame: Electron.WebFrameMain },
      value: unknown
    ) => unknown
  >(),
  trusted: null as Electron.WebContents | null
}))

vi.mock('electron', () => ({
  ipcMain: {
    on: (channel: string, listener: never) => mocks.events.set(channel, listener),
    handle: (channel: string, listener: never) => mocks.events.set(channel, listener),
    removeHandler: (channel: string) => mocks.events.delete(channel),
    removeAllListeners: (channel: string) => mocks.events.delete(channel)
  }
}))
vi.mock('../../../ipc/browser-renderer-trust', () => ({
  isTrustedBrowserMainFrame: (event: {
    sender: Electron.WebContents
    senderFrame: Electron.WebFrameMain
  }) => event.sender === mocks.trusted && event.senderFrame === event.sender.mainFrame
}))

import {
  extensionTabLayoutRow,
  registerExtensionTabLayoutHandlers,
  requestExtensionTabMutation
} from './browser-extension-tab-layout'

function mainFrame(): Electron.WebFrameMain {
  // SAFETY: the broker only compares native frame identity.
  return { url: 'file:///renderer/index.html' } as Electron.WebFrameMain
}

function setup() {
  const send = vi.fn((_channel: string, _event: BrowserExtensionTabMutation) => {})
  let frame = mainFrame()
  // SAFETY: the fake supplies exactly the native frame identity/liveness and dispatch used by the broker.
  const renderer = {
    get mainFrame() {
      return frame
    },
    isDestroyed: () => false,
    send
  } as unknown as Electron.WebContents
  const subframe = mainFrame()
  mocks.trusted = renderer
  registerExtensionTabLayoutHandlers()
  function emit(channel: string, input: unknown, senderFrame = renderer.mainFrame): unknown {
    return mocks.events.get(channel)?.({ sender: renderer, senderFrame }, input)
  }
  return {
    renderer,
    subframe,
    emit,
    send,
    replaceMainFrame: () => {
      frame = mainFrame()
    }
  }
}

const original = {
  pageId: 'original',
  worktreeId: 'workspace',
  groupId: 'strip',
  workspaceId: 'card-a',
  movable: true
}
const adjacent = { ...original, pageId: 'adjacent', workspaceId: 'card-b' }

function move(renderer: Electron.WebContents, authorized: () => boolean): Promise<boolean> {
  return requestExtensionTabMutation(
    renderer,
    {
      kind: 'move',
      beforePageId: adjacent.pageId,
      expectedPages: [adjacent.pageId, original.pageId],
      sources: [{ pageId: original.pageId, guestId: 41 }]
    },
    authorized
  )
}

afterEach(() => {
  mocks.trusted = null
  mocks.events.clear()
  vi.useRealTimers()
})

describe('extension browser tab layout authority', () => {
  it('takes tab order only from the admitted renderer main frame', () => {
    const { renderer, subframe, emit } = setup()
    emit(BROWSER_EXTENSION_TAB_LAYOUT_CHANNEL, [adjacent, original], subframe)
    expect(extensionTabLayoutRow(renderer, original.pageId)).toBeUndefined()
    emit(BROWSER_EXTENSION_TAB_LAYOUT_CHANNEL, [original, adjacent])
    expect(extensionTabLayoutRow(renderer, original.pageId)?.index).toBe(0)
    emit(BROWSER_EXTENSION_TAB_LAYOUT_CHANNEL, [adjacent, original], subframe)
    expect(extensionTabLayoutRow(renderer, original.pageId)?.index).toBe(0)
    emit(BROWSER_EXTENSION_TAB_LAYOUT_CHANNEL, [adjacent, original])
    expect(extensionTabLayoutRow(renderer, original.pageId)?.index).toBe(1)
  })

  it('returns an applied result only for the one consumed main-frame receipt', async () => {
    const { renderer, subframe, emit, send } = setup()
    emit(BROWSER_EXTENSION_TAB_LAYOUT_CHANNEL, [adjacent, original])
    const pending = move(renderer, () => true)
    const { requestId } = send.mock.calls[0][1]
    expect(emit(BROWSER_EXTENSION_TAB_MUTATION_ADMIT_CHANNEL, requestId, subframe)).toBe(false)
    expect(emit(BROWSER_EXTENSION_TAB_MUTATION_ADMIT_CHANNEL, requestId)).toBe(true)
    expect(emit(BROWSER_EXTENSION_TAB_MUTATION_ADMIT_CHANNEL, requestId)).toBe(false)
    emit(BROWSER_EXTENSION_TAB_MUTATION_REPLY_CHANNEL, { requestId, applied: false }, subframe)
    emit(BROWSER_EXTENSION_TAB_MUTATION_REPLY_CHANNEL, { requestId, applied: true })
    await expect(pending).resolves.toBe(true)
  })

  it('keeps a pending receipt with its renderer and document across a same-URL replacement', async () => {
    vi.useFakeTimers()
    const owner = setup()
    owner.emit(BROWSER_EXTENSION_TAB_LAYOUT_CHANNEL, [original, adjacent])
    const pending = move(owner.renderer, () => true)
    const settled = vi.fn()
    void pending.then(settled)
    const receipt = owner.send.mock.calls[0][1]

    const other = setup()
    expect(other.emit(BROWSER_EXTENSION_TAB_MUTATION_ADMIT_CHANNEL, receipt.requestId)).toBe(false)
    other.emit(BROWSER_EXTENSION_TAB_MUTATION_REPLY_CHANNEL, {
      requestId: receipt.requestId,
      applied: true
    })

    mocks.trusted = owner.renderer
    const oldFrame = owner.renderer.mainFrame
    owner.replaceMainFrame()
    expect(owner.renderer.mainFrame.url).toBe(oldFrame.url)
    owner.emit(BROWSER_EXTENSION_TAB_LAYOUT_CHANNEL, [original, adjacent])
    expect(owner.emit(BROWSER_EXTENSION_TAB_MUTATION_ADMIT_CHANNEL, receipt.requestId)).toBe(false)
    owner.emit(BROWSER_EXTENSION_TAB_MUTATION_REPLY_CHANNEL, {
      requestId: receipt.requestId,
      applied: true
    })

    const fresh = move(owner.renderer, () => true)
    const { requestId } = owner.send.mock.calls[1][1]
    expect(owner.emit(BROWSER_EXTENSION_TAB_MUTATION_ADMIT_CHANNEL, requestId)).toBe(true)
    owner.emit(BROWSER_EXTENSION_TAB_MUTATION_REPLY_CHANNEL, { requestId, applied: true })
    await expect(fresh).resolves.toBe(true)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(receipt.expiresAt - Date.now())
    await expect(pending).resolves.toBe(false)
  })

  it('does not grant an extension that unloads after queuing a change', async () => {
    const { renderer, emit, send } = setup()
    emit(BROWSER_EXTENSION_TAB_LAYOUT_CHANNEL, [original, adjacent])
    let current = true
    const pending = move(renderer, () => current)
    const { requestId } = send.mock.calls[0][1]
    current = false
    expect(emit(BROWSER_EXTENSION_TAB_MUTATION_ADMIT_CHANNEL, requestId)).toBe(false)
    emit(BROWSER_EXTENSION_TAB_MUTATION_REPLY_CHANNEL, { requestId, applied: true })
    await expect(pending).resolves.toBe(false)
  })
})
