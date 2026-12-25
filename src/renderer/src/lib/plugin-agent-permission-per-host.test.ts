// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest'

const AGENT = 'pi-bolt-p0123456789'
const PAIRED = 'runtime:env-1'
const SETTINGS = { nativeChatPermissionMode: 'ask' } as const
const HOSTS = [
  ['local', 'acp'],
  [PAIRED, 'pi-rpc']
] as const
const CAPABILITIES = {
  rewind: false,
  compact: false,
  contextUsage: false,
  imagePrompts: false,
  steering: 'queue',
  approvalEnforcement: 'quirky'
} as const

// The real store is slow to load once per reload, and a launch seed reads only its settings.
vi.mock('@/store', () => ({
  useAppStore: { getState: () => ({ settings: { nativeChatPermissionMode: 'ask' } }) }
}))

/** What a window that has just loaded holds: fresh modules over the same storage. */
async function loadWindow() {
  vi.resetModules()
  const directory = await import('./plugin-agent-directory')
  const modes = await import('../../../shared/agent-chat-permission-mode')
  const seeds = await import('../../../shared/native-chat-session-option-defaults')
  const launch = await import('./launch-structured-agent-session')
  return { directory, modes, seeds, launch }
}

function expectEachHostItsOwn(page: Awaited<ReturnType<typeof loadWindow>>): void {
  const localLaunch = page.launch.createStructuredAgentSessionLaunchIntent(
    'repo::/w',
    AGENT,
    'local',
    undefined,
    undefined,
    false
  )
  expect(localLaunch.seedOptions?.permissionMode).toBe('ask')
  expect(page.seeds.structuredLaunchSeedOptions(SETTINGS, AGENT)?.permissionMode).toBe('ask')
  expect(page.seeds.structuredLaunchSeedOptions(SETTINGS, AGENT, PAIRED)?.permissionMode).toBe(
    'full-access'
  )
  expect(page.modes.agentChatPermissionModes(AGENT)?.modes).toEqual(['ask', 'full-access'])
  expect(page.modes.agentChatPermissionModes(AGENT, PAIRED)?.modes).toEqual(['full-access'])
}

beforeEach(() => localStorage.clear())

describe('a plugin agent listed with a different driver on each host', () => {
  it.each([
    ['this computer first', HOSTS],
    ['the paired host first', [HOSTS[1], HOSTS[0]]]
  ])('keeps each host its own modes and seeds, %s and after a reload', async (_name, order) => {
    const first = await loadWindow()
    for (const [executionHostId, driver] of order) {
      first.directory.recordHostPluginAgents(executionHostId, [
        { agent: AGENT, capabilities: CAPABILITIES, driver }
      ])
    }
    expectEachHostItsOwn(first)

    expectEachHostItsOwn(await loadWindow())
  })

  it.each([
    ['this build knows the driver', { driver: 'pi-durable' as const }],
    ['the driver is newer than this build', {}]
  ])('never offers Ask for a row that has only Full access when %s', async (_name, row) => {
    const first = await loadWindow()
    first.directory.recordHostPluginAgents(PAIRED, [
      { agent: AGENT, capabilities: CAPABILITIES, fullAccessOnly: true, ...row }
    ])

    for (const page of [first, await loadWindow()]) {
      expect(page.modes.agentChatPermissionModes(AGENT, PAIRED)?.modes).toEqual(['full-access'])
    }
  })

  it('ignores a driver stored without its host', async () => {
    localStorage.setItem('quirky:pluginAgentDrivers:v1', JSON.stringify({ [AGENT]: 'pi-rpc' }))

    const page = await loadWindow()

    expect(page.modes.agentChatPermissionModes(AGENT)?.modes).toEqual(['ask', 'full-access'])
  })
})
