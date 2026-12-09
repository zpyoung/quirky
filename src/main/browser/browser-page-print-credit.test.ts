import { describe, expect, it, vi } from 'vitest'
import {
  browserViewerWithPrintCredit,
  creditBrowserViewerInput,
  runWithBrowserViewerInput,
  takeBrowserViewerInputCredit,
  watchBrowserPrintInput,
  withdrawBrowserPrintCredit
} from './browser-page-input-credit'
import { sendGuestCdpCommand } from './guest-cdp-command'

function makeGuest(id: number) {
  return {
    id,
    isDestroyed: () => false,
    isCrashed: () => false,
    setIgnoreMenuShortcuts: vi.fn(),
    debugger: { sendCommand: vi.fn(async () => ({})) }
  }
}

const caller = { kind: 'paired-device', deviceId: 'desktop' } as const

describe('streamed print input attribution', () => {
  it('keeps the opener’s print credit even after a popup spends its navigation credit', async () => {
    const root = makeGuest(10)
    const stop = watchBrowserPrintInput(root, () => ({ root, printable: true }))
    try {
      await runWithBrowserViewerInput(root, caller, async () => creditBrowserViewerInput(root))
      expect(takeBrowserViewerInputCredit(root)).toBe('desktop')
      expect(browserViewerWithPrintCredit(root)).toBe('desktop')
      withdrawBrowserPrintCredit(root)
      expect(browserViewerWithPrintCredit(root)).toBeUndefined()
    } finally {
      stop()
    }
  })

  it.each([
    ['Input.dispatchMouseEvent', 'mouseReleased'],
    ['Input.dispatchKeyEvent', 'rawKeyDown']
  ])(
    'credits only delivered paired input (%s %s) and clears it during an agent command',
    async (method, type) => {
      const root = makeGuest(10)
      const popup = makeGuest(11)
      let printable = true
      const stop = watchBrowserPrintInput(popup, () => ({ root, printable }))
      try {
        await runWithBrowserViewerInput(popup, caller, () =>
          sendGuestCdpCommand(popup, 'Input.dispatchMouseEvent', { type: 'mouseMoved' })
        )
        expect(browserViewerWithPrintCredit(root)).toBeUndefined()
        await runWithBrowserViewerInput(popup, caller, () =>
          sendGuestCdpCommand(popup, method, { type })
        )
        expect(browserViewerWithPrintCredit(root)).toBe('desktop')
        expect(takeBrowserViewerInputCredit(popup)).toBeUndefined()
        printable = false
        await runWithBrowserViewerInput(popup, caller, () =>
          sendGuestCdpCommand(popup, method, { type })
        )
        expect(browserViewerWithPrintCredit(root)).toBeUndefined()
      } finally {
        stop()
      }
    }
  )
})
