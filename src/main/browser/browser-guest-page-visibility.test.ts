import { describe, expect, it, vi } from 'vitest'
import { BROWSER_GUEST_PAGE_VISIBILITY_CHANNEL } from '../../shared/browser-guest-page-visibility'

const { on } = vi.hoisted(() => ({ on: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { on } }))

import { listenForBrowserGuestPageVisibility } from './browser-guest-page-visibility'

const internalChannel = 'GUEST_INSTANCE_VISIBILITY_CHANGE'

describe('guest page visibility', () => {
  it('keeps a background tab hidden when Electron restores the embedder window', () => {
    listenForBrowserGuestPageVisibility()
    const handler = on.mock.calls.find(
      ([channel]) => channel === BROWSER_GUEST_PAGE_VISIBILITY_CHANNEL
    )?.[1]
    const mainFrame = { _sendInternal: vi.fn(), detached: false }
    const send = vi.fn()
    const guest = { getType: () => 'webview', _sendInternal: send, mainFrame }
    const event = { sender: guest, senderFrame: mainFrame }

    handler(event, 'hidden')
    guest._sendInternal(internalChannel, 'visible')
    expect(send).toHaveBeenLastCalledWith(internalChannel, 'hidden')

    handler(event, 'visible')
    expect(mainFrame._sendInternal).toHaveBeenLastCalledWith(internalChannel, 'visible')
    guest._sendInternal(internalChannel, 'hidden')
    handler(event, 'visible')
    expect(mainFrame._sendInternal).toHaveBeenLastCalledWith(internalChannel, 'hidden')
  })
})
