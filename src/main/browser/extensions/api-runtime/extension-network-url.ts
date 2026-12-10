import { CHROME_WEB_STORE_ORIGIN } from '../../../../shared/browser-extensions'

const WEB_STORE_HOST = new URL(CHROME_WEB_STORE_ORIGIN).hostname
const networkUrl = /^(?:https?|wss?):\/\//i

export function extensionObservableNetworkUrl(raw: string): URL | null {
  if (!networkUrl.test(raw)) {
    return null
  }
  const url = URL.parse(raw)
  if (!url) {
    return null
  }
  const host = url.hostname.replace(/\.+$/, '')
  return host === WEB_STORE_HOST || host === 'chrome.google.com' ? null : url
}
