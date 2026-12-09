// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { BROWSER_GUEST_EDIT_REPORT_CHANNEL } from '../../../shared/browser-guest-discard-protection'
import {
  installBrowserGuestEditReport,
  PRELOAD_BROWSER_GUEST_EDIT_REPORT_CHANNEL
} from './browser-guest-edit-report'

describe('browser guest edit report', () => {
  it('uses the shared channel', () => {
    expect(PRELOAD_BROWSER_GUEST_EDIT_REPORT_CHANNEL).toBe(BROWSER_GUEST_EDIT_REPORT_CHANNEL)
  })

  it('reports a document once, and only for trusted edits', () => {
    const send = vi.fn()
    installBrowserGuestEditReport(send)
    window.dispatchEvent(new Event('input'))
    expect(send).not.toHaveBeenCalled()
    const trusted = (): Event => {
      const event = new Event('input')
      Object.defineProperty(event, 'isTrusted', { value: true })
      return event
    }
    window.dispatchEvent(trusted())
    window.dispatchEvent(trusted())
    expect(send).toHaveBeenCalledTimes(1)
  })
})
