import type { BrowserCookieDeleteResult } from '../../shared/runtime-browser-contracts'
import { BrowserError } from './browser-error'
import { cdpCookiesFromCommand } from './browser-cdp-cookie'
import { normalizeCookieDomain } from './browser-cookie-import-policy'

type CookieDeleteTarget = { domain?: string; url?: string; pageUrl: string }
type CookieCommand = (method: string, params?: Record<string, unknown>) => Promise<unknown>

function cookieDeleteHost({ domain, url, pageUrl }: CookieDeleteTarget): string {
  if (domain) {
    const host = normalizeCookieDomain(domain)
    if (!host) {
      throw new BrowserError('invalid_argument', 'Invalid cookie domain.')
    }
    return host
  }
  const page = URL.parse(url ?? pageUrl)
  if (!page?.hostname || (page.protocol !== 'http:' && page.protocol !== 'https:')) {
    throw new BrowserError(
      'invalid_argument',
      url ? 'Invalid cookie URL.' : 'The tab has no cookie domain; pass --domain or --url.'
    )
  }
  return page.hostname
}

/** Delete only exact stored identities, including the path and the CHIPS partition key. */
export async function deleteBrowserCookiesByName(
  send: CookieCommand,
  name: string,
  target: CookieDeleteTarget
): Promise<BrowserCookieDeleteResult> {
  const host = cookieDeleteHost(target)
  let deleted = false
  for (const cookie of cdpCookiesFromCommand(await send('Network.getAllCookies'))) {
    const { domain, path, partitionKey, partitionKeyOpaque } = cookie
    if (
      cookie.name !== name ||
      !domain ||
      typeof path !== 'string' ||
      partitionKeyOpaque ||
      (domain !== host &&
        domain !== `.${host}` &&
        (target.domain || !domain.startsWith('.') || !host.endsWith(domain)))
    ) {
      continue
    }
    await send('Network.deleteCookies', {
      name,
      domain,
      path,
      ...(partitionKey ? { partitionKey } : {})
    })
    deleted = true
  }
  return { deleted }
}
