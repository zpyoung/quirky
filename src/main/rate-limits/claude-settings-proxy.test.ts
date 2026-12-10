import { afterEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { fetchClaudeOAuthUsage } from './claude-oauth-usage-request'

vi.mock('node:fs/promises', () => ({
  readFile: vi.fn(async (path: string) =>
    JSON.stringify(
      path.endsWith('/managed-settings.json')
        ? { env: { https_proxy: 'http://managed.example:8080', NO_PROXY: 'localhost' } }
        : { env: { https_proxy: 'http://account.example:8080', no_proxy: '127.0.0.1' } }
    )
  )
}))

afterEach(() => setMainHttpClient(null))

it('routes Claude quota through the effective settings proxy without changing the app route', async () => {
  const fetch = vi.fn()
  const fetchThroughProxy = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ five_hour: { utilization: 17 } }))
  setMainHttpClient({ fetch, fetchThroughProxy, proxySession: () => null })

  await expect(
    fetchClaudeOAuthUsage('fixture-token', undefined, {
      configDir: '/claude/profile-a',
      networkProxySettings: { httpProxyUrl: 'http://app.example:8080' }
    })
  ).resolves.toMatchObject({ session: { usedPercent: 17 } })
  expect(fetchThroughProxy).toHaveBeenCalledWith(
    { httpProxyUrl: 'http://managed.example:8080', httpProxyBypassRules: '127.0.0.1;localhost' },
    'https://api.anthropic.com/api/oauth/usage',
    expect.objectContaining({
      credentials: 'omit',
      headers: expect.objectContaining({ Authorization: 'Bearer fixture-token' })
    })
  )
  expect(fetch).not.toHaveBeenCalled()
})
