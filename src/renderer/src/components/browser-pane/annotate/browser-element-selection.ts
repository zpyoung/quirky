import type { BrowserGrabPayload } from '../../../../../shared/browser-grab-types'

export function browserElementSelectionKey({ page, target }: BrowserGrabPayload): string {
  return `${page.sanitizedUrl}\n${target.fullPath ?? target.elementPath ?? target.selector}`
}

export function replaceBrowserSelectionAnchor(
  current: readonly BrowserGrabPayload[],
  payload: BrowserGrabPayload
): readonly BrowserGrabPayload[] {
  const key = browserElementSelectionKey(payload)
  return [
    ...current.slice(0, -1).filter((item) => browserElementSelectionKey(item) !== key),
    payload
  ]
}
