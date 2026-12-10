import type { BrowserFindInPageResult } from '../../../../../shared/runtime-browser-contracts'

export type BrowserFindOptions = { forward?: boolean; findNext?: boolean }
export type BrowserFindResultEvent = { result: BrowserFindInPageResult & { requestId: number } }

export type BrowserFindTarget = {
  findInPage(text: string, options?: BrowserFindOptions): number
  stopFindInPage(action: 'clearSelection'): void
  addEventListener(type: 'found-in-page', listener: (event: BrowserFindResultEvent) => void): void
  removeEventListener(
    type: 'found-in-page',
    listener: (event: BrowserFindResultEvent) => void
  ): void
}
