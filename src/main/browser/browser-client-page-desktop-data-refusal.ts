import type { BrowserClientAutomationMethod } from '../../shared/browser-client-automation-protocol'
import { isPasteChord } from './cdp-keyboard-us-layout'

export function browserClientPageDesktopDataRefusal(
  method: BrowserClientAutomationMethod,
  params: Record<string, unknown>
): { code: string; message: string } | null {
  switch (method) {
    case 'browser.cookie.get':
    case 'browser.cookie.set':
    case 'browser.cookie.delete':
      return {
        code: 'browser_client_cookies_unsupported',
        message:
          "This page is shown on the paired desktop. You can use its sign-ins, but can't read or change its cookies."
      }
    case 'browser.clipboardRead':
      return {
        code: 'browser_client_clipboard_unsupported',
        message: "This host can't read the paired desktop's clipboard."
      }
    case 'browser.clipboardWrite':
      return {
        code: 'browser_client_clipboard_unsupported',
        message:
          "This host can't write to the paired desktop's clipboard. Use quirky type or quirky fill instead."
      }
    case 'browser.keypress':
      return isPasteChord(params.key)
        ? {
            code: 'browser_client_clipboard_unsupported',
            message:
              "This host can't paste from the paired desktop's clipboard. Use quirky type or quirky fill instead."
          }
        : null
    default:
      return null
  }
}
