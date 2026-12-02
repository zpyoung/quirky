import { describe, expect, it } from 'vitest'
import { buildPluginServiceEnv } from './plugin-service-env'

const loginShellEnv = {
  PATH: '/opt/bin:/usr/bin',
  HOME: '/Users/z',
  ELECTRON_RUN_AS_NODE: '1',
  ATLASSIAN_API_TOKEN: 'shell-tok',
  ATLASSIAN_SITE: 'acme',
  HUB_POLL_SECONDS: '60',
  HUB_MODE: 'fast',
  GITHUB_TOKEN: 'gh-tok'
}

describe('buildPluginServiceEnv', () => {
  const base = {
    loginShellEnv,
    secrets: { ATLASSIAN_API_TOKEN: 'secret-tok', GITHUB_TOKEN: 'undeclared-secret' },
    patterns: ['ATLASSIAN_API_TOKEN', 'ATLASSIAN_SITE', 'HUB_*', 'ELECTRON_RUN_AS_NODE'],
    token: 'svc-token',
    dataDir: '/data/hub'
  }

  it.each([
    ['declared name from the shell', 'ATLASSIAN_SITE', 'acme'],
    ['secret replaces the shell value', 'ATLASSIAN_API_TOKEN', 'secret-tok'],
    ['prefix pattern matches', 'HUB_POLL_SECONDS', '60'],
    ['prefix pattern matches every name', 'HUB_MODE', 'fast'],
    ['allowlisted PATH comes from the login shell', 'PATH', '/opt/bin:/usr/bin'],
    ['allowlisted HOME', 'HOME', '/Users/z'],
    ['token is added', 'QUIRKY_SERVICE_TOKEN', 'svc-token'],
    ['data dir is added', 'QUIRKY_PLUGIN_DATA_DIR', '/data/hub'],
    ['undeclared shell variable is not passed', 'GITHUB_TOKEN', undefined],
    ['Electron node mode is never passed', 'ELECTRON_RUN_AS_NODE', undefined],
    ['PORT is absent without an auto port', 'PORT', undefined]
  ])('%s', (_label, name, expected) => {
    expect(buildPluginServiceEnv(base)[name]).toBe(expected)
  })

  it('injects a stored secret that only matches a prefix pattern and is absent from the shell', () => {
    const env = buildPluginServiceEnv({
      ...base,
      secrets: { HUB_API_KEY: 'only-secret' },
      patterns: ['HUB_*']
    })
    expect(env.HUB_API_KEY).toBe('only-secret')
  })

  it('adds PORT for an auto port', () => {
    expect(buildPluginServiceEnv({ ...base, port: 41234 }).PORT).toBe('41234')
  })

  it('never lets a pattern override the Quirky-provided variables', () => {
    const env = buildPluginServiceEnv({
      ...base,
      loginShellEnv: { ...loginShellEnv, QUIRKY_SERVICE_TOKEN: 'shell' },
      patterns: ['QUIRKY_SERVICE_TOKEN']
    })
    expect(env.QUIRKY_SERVICE_TOKEN).toBe('svc-token')
  })
})
