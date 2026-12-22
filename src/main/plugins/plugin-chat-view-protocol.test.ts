import { describe, expect, it, vi } from 'vitest'
import { handlePluginViewRequest } from './plugin-chat-view-protocol'

const HASH = 'a'.repeat(64)

describe('the plugin view scheme', () => {
  it('serves what the approvals vouch for, as a module a file window may import', async () => {
    const readFile = vi.fn(async () => Buffer.from('export default 1'))

    const response = await handlePluginViewRequest(
      new Request(`quirky-plugin-view://${HASH}/view/my%20view.mjs`),
      readFile
    )

    expect(readFile).toHaveBeenCalledWith(HASH, 'view/my view.mjs')
    expect(response.headers.get('Content-Type')).toBe('text/javascript')
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
    await expect(response.text()).resolves.toBe('export default 1')
  })

  it.each([
    ['a file nobody approved', `quirky-plugin-view://${HASH}/view/other.mjs`, 'GET', 404],
    ['a file type a view never has', `quirky-plugin-view://${HASH}/quirky-plugin.json`, 'GET', 404],
    ['an address without a content hash', 'quirky-plugin-view://board/view/index.mjs', 'GET', 404],
    ['a write', `quirky-plugin-view://${HASH}/view/index.mjs`, 'POST', 405]
  ])('refuses %s', async (_name, url, method, status) => {
    const response = await handlePluginViewRequest(new Request(url, { method }), async () => null)

    expect(response.status).toBe(status)
  })
})
