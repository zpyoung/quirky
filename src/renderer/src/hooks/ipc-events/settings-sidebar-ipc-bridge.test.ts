// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { usePluginApprovalRequest } from '@/components/settings/plugin-approval-request'
import { registerSettingsAndSidebarIpcBridge } from './settings-sidebar-ipc-bridge'

const openSettingsPage = vi.fn()
const openSettingsTarget = vi.fn()

vi.mock('../../store', () => ({
  useAppStore: { getState: () => ({ openSettingsPage, openSettingsTarget }) }
}))

const request = { pluginKey: 'acme.pi-bolt', subject: { kind: 'agent', id: 'pi-bolt' } } as const

/** Any subscription the bridge makes that a case doesn't care about. */
function anyApi(overrides: Record<string, unknown> = {}): unknown {
  return new Proxy(overrides, {
    get: (target, key) => (key in target ? Reflect.get(target, key) : () => () => {})
  })
}

function install(ui: Record<string, unknown>): void {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ui: anyApi({
        consumePendingOpenSettings: () => Promise.resolve(false),
        ...ui
      }),
      mobile: anyApi({
        consumePendingUnpairedDeviceAuthFailure: () => Promise.resolve(false),
        consumePendingPairingNotifications: () => Promise.resolve([])
      }),
      settings: anyApi()
    }
  })
}

beforeEach(() => usePluginApprovalRequest.setState({ request: null }))

afterEach(() => {
  vi.clearAllMocks()
  Reflect.deleteProperty(window, 'api')
})

describe('plugin approval requests', () => {
  it('takes the one waiting at mount and goes to Settings, Plugins', async () => {
    const consume = vi.fn().mockResolvedValue(request)
    install({ consumePendingPluginApproval: consume })

    registerSettingsAndSidebarIpcBridge([])
    await new Promise((resolve) => setTimeout(resolve))

    expect(usePluginApprovalRequest.getState().request).toEqual(request)
    expect(openSettingsTarget).toHaveBeenCalledWith({ pane: 'plugins', repoId: null })
    expect(openSettingsPage).toHaveBeenCalledOnce()
  })

  it('takes a pushed request so a reload does not reopen it', async () => {
    let push: ((value: typeof request) => void) | undefined
    const consume = vi.fn().mockResolvedValue(null)
    install({
      consumePendingPluginApproval: consume,
      onOpenPluginApproval: (callback: (value: typeof request) => void) => {
        push = callback
        return () => {}
      }
    })
    registerSettingsAndSidebarIpcBridge([])
    await new Promise((resolve) => setTimeout(resolve))
    expect(openSettingsPage).not.toHaveBeenCalled()

    push?.(request)

    expect(usePluginApprovalRequest.getState().request).toEqual(request)
    expect(openSettingsPage).toHaveBeenCalledOnce()
    expect(consume).toHaveBeenCalledTimes(2)
  })

  it('does nothing on a client without approval requests', () => {
    install({ onOpenPluginApproval: undefined, consumePendingPluginApproval: undefined })

    expect(() => registerSettingsAndSidebarIpcBridge([])).not.toThrow()
    expect(openSettingsPage).not.toHaveBeenCalled()
  })
})
