import { describe, expect, it, vi } from 'vitest'
import { resolveAntigravityUsageEnv } from './antigravity-usage-proxy'

describe('system proxy routing for agy usage', () => {
  it('uses a compatible first PAC route across quota and OAuth without needing a fallback send', async () => {
    const system = () => ({ resolveProxy: async () => 'PROXY relay.example.invalid:8080; DIRECT' })
    expect(
      await resolveAntigravityUsageEnv({ PATH: '/bin' }, undefined, { proxySession: system })
    ).toMatchObject({
      PATH: '/bin',
      HTTPS_PROXY: 'http://relay.example.invalid:8080',
      https_proxy: 'http://relay.example.invalid:8080'
    })
  })

  it('does not guess a single route when quota and token refresh use different routes', async () => {
    const system = () => ({
      resolveProxy: async (url: string) =>
        url.includes('oauth2.') ? 'DIRECT' : 'PROXY relay.example.invalid:8080'
    })
    expect(await resolveAntigravityUsageEnv({}, undefined, { proxySession: system })).toBeNull()
  })

  it('does not promote a later DIRECT route after an unsupported first route', async () => {
    const proxySession = () => ({
      resolveProxy: async () => 'SOCKS relay.example.invalid:1080; DIRECT'
    })
    expect(await resolveAntigravityUsageEnv({}, undefined, { proxySession })).toBeNull()
  })

  it('refuses a system lookup that does not settle within the deadline', async () => {
    vi.useFakeTimers()
    try {
      const lookup = Promise.withResolvers<string>().promise
      const proxySession = () => ({ resolveProxy: () => lookup })
      const result = resolveAntigravityUsageEnv({}, undefined, { proxySession })
      await vi.advanceTimersByTimeAsync(1000)
      expect(await result).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not fall back to the shell or PAC if the explicitly configured proxy is invalid', async () => {
    const system = vi.fn(() => ({ resolveProxy: async () => 'DIRECT' }))
    const result = await resolveAntigravityUsageEnv(
      { HTTPS_PROXY: 'http://shell.example.invalid:8080' },
      { httpProxyUrl: 'ftp://configured.example.invalid:8080' },
      { proxySession: system }
    )
    expect(result).toBeNull()
    expect(system).not.toHaveBeenCalled()
  })

  it('honors explicit shell bypass and Quirky settings without consulting PAC', async () => {
    const resolveProxy = vi.fn(async () => 'DIRECT')
    const proxySession = vi.fn(() => ({ resolveProxy }))
    const env = { NO_PROXY: 'shell.example.invalid' }
    expect(await resolveAntigravityUsageEnv(env, undefined, { proxySession })).toBe(env)
    expect(
      await resolveAntigravityUsageEnv(
        env,
        { httpProxyUrl: 'http://explicit.example.invalid:8080' },
        { proxySession }
      )
    ).toMatchObject({
      HTTPS_PROXY: 'http://explicit.example.invalid:8080',
      NO_PROXY: ''
    })
    expect(resolveProxy).not.toHaveBeenCalled()
  })
})
