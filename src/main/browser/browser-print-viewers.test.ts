import { describe, expect, it, vi } from 'vitest'
import type { BrowserScreencastPrintResult } from '../../shared/runtime-browser-contracts'
import {
  addBrowserPrintViewer,
  printForBrowserViewer,
  readBrowserPrintPdf,
  releaseBrowserPrintPdf
} from './browser-print-viewers'

describe('streamed browser print', () => {
  it('keeps a popup print across reconnect only for the initiating device and releases the last slice', async () => {
    const pdf = Buffer.alloc(2 * 1024 * 1024 + 3, 17)
    const otherViewer = vi.fn()
    const stopOther = addBrowserPrintViewer(2, { deviceId: 'other', emit: otherViewer })
    const stopOpener = addBrowserPrintViewer(1, { deviceId: 'desktop', emit: vi.fn() })
    const frame = { printToPDF: vi.fn(async () => pdf) }
    const receivers = new Set([2, 1])
    expect(printForBrowserViewer(2, frame, 'unsubscribed', 'Receipt', receivers)).toBe(false)
    expect(printForBrowserViewer(2, frame, 'desktop', 'Receipt', receivers)).toBe(true)
    expect(printForBrowserViewer(2, frame, 'desktop', 'Receipt', receivers)).toBe(true)
    stopOpener()
    await Promise.resolve()
    const emit = vi.fn<(event: BrowserScreencastPrintResult) => void>()
    const stopPopup = addBrowserPrintViewer(2, { deviceId: 'desktop', emit })
    try {
      expect(frame.printToPDF).toHaveBeenCalledTimes(1)
      expect(otherViewer).not.toHaveBeenCalled()
      const print = emit.mock.calls[0]?.[0]
      expect(print?.title).toBe('Receipt')
      if (!print) {
        throw new Error('No print was delivered')
      }
      const { printId } = print
      expect(releaseBrowserPrintPdf('other', printId)).toBe(false)
      expect(() => readBrowserPrintPdf('other', { printId })).toThrow('no longer available')
      const first = readBrowserPrintPdf('desktop', { printId })
      const last = readBrowserPrintPdf('desktop', { printId, offset: first.bytesRead })
      expect(first.eof).toBe(false)
      expect(last.eof).toBe(true)
      expect(
        Buffer.concat([
          Buffer.from(first.contentBase64, 'base64'),
          Buffer.from(last.contentBase64, 'base64')
        ]).equals(pdf)
      ).toBe(true)
      expect(() => readBrowserPrintPdf('desktop', { printId })).toThrow('no longer available')
    } finally {
      stopPopup()
      stopOther()
    }
  })
})
