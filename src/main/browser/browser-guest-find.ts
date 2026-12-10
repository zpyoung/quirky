import type { WebContents } from 'electron'
import type { BrowserFindInPageResult } from '../../shared/runtime-browser-contracts'
import { BrowserError } from './browser-error'

export async function findBrowserGuestText(
  guest: WebContents,
  text: string,
  options: { forward?: boolean; findNext?: boolean },
  signal?: AbortSignal
): Promise<BrowserFindInPageResult> {
  signal?.throwIfAborted()
  const { promise, resolve, reject } = Promise.withResolvers<BrowserFindInPageResult>()
  let requestId: number | undefined
  let latest: BrowserFindInPageResult | undefined
  const cleanup = (): void => {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    guest.removeListener('found-in-page', found)
    guest.removeListener('destroyed', destroyed)
  }
  const abort = (): void => {
    cleanup()
    reject(signal?.reason)
  }
  const destroyed = (): void => {
    cleanup()
    reject(new BrowserError('browser_tab_not_found', 'Tab is no longer available.'))
  }
  const found = (_event: Electron.Event, result: Electron.Result): void => {
    if (result.requestId !== requestId) {
      return
    }
    latest = { activeMatchOrdinal: result.activeMatchOrdinal, matches: result.matches }
    if (result.finalUpdate) {
      cleanup()
      resolve(latest)
    }
  }
  const timer = setTimeout(() => {
    cleanup()
    if (latest) {
      resolve(latest)
    } else {
      reject(new BrowserError('browser_error', 'Find in page did not answer.'))
    }
  }, 5_000)
  guest.on('found-in-page', found)
  guest.once('destroyed', destroyed)
  signal?.addEventListener('abort', abort, { once: true })
  try {
    requestId = guest.findInPage(text, options)
  } catch (error) {
    cleanup()
    reject(error)
  }
  return promise
}
