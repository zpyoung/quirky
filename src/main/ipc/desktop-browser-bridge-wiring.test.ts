import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshConnectionState, SshTarget } from '../../shared/ssh-types'

const { targets } = vi.hoisted(() => {
  const targets: SshTarget[] = []
  return { targets }
})

vi.mock('electron', () => ({ webContents: { fromId: () => null } }))
vi.mock('../browser/browser-manager', () => ({ browserManager: {} }))
vi.mock('../runtime/rpc/methods', () => ({ ALL_RPC_METHODS: [] }))
vi.mock('./ssh/ssh-ipc-context', () => ({ persistedStore: null }))
vi.mock('../managed-server/lifecycle/quirkyd-managed-tunnel', () => ({
  ensureQuirkydManagedTunnel: vi.fn()
}))
vi.mock('../ssh/targets/ssh-target-registry', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getSshTargetRegistryStore: () => ({
    listTargets: () => targets.filter(({ owner }) => owner === undefined),
    getQuirkydRuntimeClaims: () => ({ listTargets: () => targets })
  })
}))
vi.mock('../../shared/managed-quirkyd-ssh-owner', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getManagedQuirkydFenceEnvironmentId: (target: SshTarget) => `env-${target.id}`
}))
vi.mock('./runtime-environments/runtime-environment-connectivity-handlers', () => ({
  isRuntimeEnvironmentManuallyDisconnected: () => false
}))
vi.mock('../../shared/runtime-environment-store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveEnvironment: (_userDataPath: string, environmentId: string) => ({ environmentId })
}))
vi.mock('../../shared/runtime-environments', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getQuirkydSshDeployment: ({ environmentId }: { environmentId: string }) => ({
    sshTargetId: environmentId.slice('env-'.length)
  })
}))

import { listDesktopBrowserBridgeCandidates } from './desktop-browser-bridge-wiring'
import en from '../../renderer/src/i18n/locales/en.json'
import {
  DESKTOP_BROWSER_BRIDGE_ROUTING_OPT_OUT_LABEL,
  DESKTOP_BROWSER_BRIDGE_ROUTING_SETTING_LABEL,
  DESKTOP_BROWSER_BRIDGE_SETTING_LABEL,
  DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_MESSAGE
} from '../../shared/desktop-browser-bridge-protocol'

const host = (id: string, extra: Partial<SshTarget> = {}): SshTarget => ({
  id,
  label: id,
  host: `${id}.example.com`,
  port: 22,
  username: 'me',
  ...extra
})
const connected = {
  getState: (targetId: string): SshConnectionState => ({
    targetId,
    status: 'connected',
    error: null,
    reconnectAttempt: 0
  })
}

beforeEach(() => {
  targets.length = 0
})

describe('which managed hosts may attach the desktop browser bridge', () => {
  it('attaches a host with no saved switch or an explicit true, never an explicit false', () => {
    targets.push(
      host('absent'),
      host('on', { allowRemoteCliControl: true }),
      host('off', { allowRemoteCliControl: false }),
      host('recipe', { owner: { type: 'on-demand-runtime', runtimeId: 'env-recipe' } })
    )

    const candidates = listDesktopBrowserBridgeCandidates('/user-data', connected)

    expect(candidates.map((candidate) => candidate.targetId)).toEqual(['absent', 'on', 'recipe'])
  })

  it('never attaches a stopped direct or recipe host even when otherwise allowed', () => {
    targets.push(
      host('direct', { allowRemoteCliControl: true, desktopBrowserControlStopped: true }),
      host('recipe-stopped', {
        owner: { type: 'on-demand-runtime', runtimeId: 'env-recipe-stopped' },
        desktopBrowserControlStopped: true
      }),
      host('other', { allowRemoteCliControl: true })
    )

    expect(
      listDesktopBrowserBridgeCandidates('/user-data', connected).map(
        (candidate) => candidate.targetId
      )
    ).toEqual(['other'])
  })
})

describe('the error a host gets while no desktop is attached', () => {
  it('names the routing setting as the desktop UI labels it', () => {
    const copy = en.settings.browser.sshWorkspaceRouting
    expect(DESKTOP_BROWSER_BRIDGE_ROUTING_SETTING_LABEL).toBe(
      `Settings › ${en.auto.components.settings.Settings.c46215ea03} › ${copy.rowTitle}`
    )
    expect(`${DESKTOP_BROWSER_BRIDGE_ROUTING_OPT_OUT_LABEL}:`).toBe(copy.disabledHosts)
    for (const label of [
      DESKTOP_BROWSER_BRIDGE_SETTING_LABEL,
      DESKTOP_BROWSER_BRIDGE_ROUTING_SETTING_LABEL,
      DESKTOP_BROWSER_BRIDGE_ROUTING_OPT_OUT_LABEL,
      copy.optionHost
    ]) {
      expect(DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_MESSAGE).toContain(label)
    }
  })
})
