import {
  DEFAULT_SEARCH_ENGINE,
  normalizeBrowserNavigationUrl
} from '../../../src/shared/browser-url'
import { QUIRKY_BROWSER_BLANK_URL } from '../../../src/shared/constants'

export function normalizeBrowserUrl(value: string): string | null {
  if (isBlankBrowserUrl(value)) {
    return 'about:blank'
  }
  const url = normalizeBrowserNavigationUrl(value, DEFAULT_SEARCH_ENGINE)
  return url === QUIRKY_BROWSER_BLANK_URL ? 'about:blank' : url
}

export function displayBrowserUrl(value: string | null | undefined): string {
  const trimmed = value?.trim() ?? ''
  return isBlankBrowserUrl(trimmed) ? 'about:blank' : trimmed
}

export function compactMobileBrowserFileAddress(value: string): string | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'file:') {
      return null
    }
    const segments = url.pathname.split('/').filter(Boolean)
    const encodedFilename = segments.at(-1)
    if (!encodedFilename) {
      return 'file:'
    }
    try {
      return `file: …/${decodeURIComponent(encodedFilename)}`
    } catch {
      return `file: …/${encodedFilename}`
    }
  } catch {
    return null
  }
}

export function isBlankBrowserUrl(value: string | null | undefined): boolean {
  const trimmed = value?.trim() ?? ''
  return !trimmed || trimmed === 'about:blank' || trimmed.startsWith('data:text/html')
}
