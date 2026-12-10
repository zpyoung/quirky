import { describe, expect, it } from 'vitest'
import { deleteBrowserCookiesByName } from './browser-cookie-delete-by-name'

const partitionKey = { topLevelSite: 'https://example.org', hasCrossSiteAncestor: true }
const inventory = [
  { name: 'session', domain: 'app.example.com', path: '/' },
  { name: 'session', domain: '.example.com', path: '/account', partitionKey },
  { name: 'session', domain: 'other.example.com', path: '/' },
  { name: 'other', domain: 'app.example.com', path: '/' },
  { name: 'session', domain: 'example.com', path: '/' },
  { name: 'session', domain: '.example.com', path: '/opaque', partitionKeyOpaque: true }
]

function cookieStore() {
  const deleted: unknown[] = []
  const send = async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
    if (method === 'Network.getAllCookies') {
      return { cookies: inventory }
    }
    expect(method).toBe('Network.deleteCookies')
    deleted.push(params)
    return {}
  }
  return { send, deleted }
}

describe('deleteBrowserCookiesByName', () => {
  it('deletes host and parent domain cookies without touching unrelated, host-only or opaque cookies', async () => {
    const { send, deleted } = cookieStore()
    expect(
      await deleteBrowserCookiesByName(send, 'session', { pageUrl: 'https://app.example.com' })
    ).toEqual({ deleted: true })
    expect(deleted).toEqual(inventory.slice(0, 2))
  })

  it('uses an explicit domain exactly and reports no match', async () => {
    const { send, deleted } = cookieStore()
    const target = { pageUrl: 'about:blank', domain: '.app.example.com' }
    expect(await deleteBrowserCookiesByName(send, 'missing', target)).toEqual({ deleted: false })
    await deleteBrowserCookiesByName(send, 'session', target)
    expect(deleted).toEqual([inventory[0]])
  })
})
