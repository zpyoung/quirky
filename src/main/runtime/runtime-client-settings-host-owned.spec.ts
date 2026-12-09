import { describe, expect, it, vi } from 'vitest'
import { RuntimeClientSettingsController } from './runtime-client-settings'
import { createGlobalSettingsFixture } from '../../shared/global-settings-test-fixture'
import type { GlobalSettings } from '../../shared/global-settings-types'
import { SettingsUpdate } from '../../shared/rpc-contract/client-settings-params'

function controllerFor(settings: Partial<GlobalSettings>, notifyReposChanged = vi.fn()) {
  const state = { ...createGlobalSettingsFixture({ workspaceDir: '/w' }), ...settings }
  const updateSettings = vi.fn()
  const store = { getSettings: () => state, updateSettings }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only getSettings and updateSettings are reachable from get() and update().
  const controller = new RuntimeClientSettingsController(store as never, notifyReposChanged)
  return { controller, updateSettings, notifyReposChanged }
}

describe('host-owned settings of a paired client', () => {
  it('reports every host-owned setting, with a default for one never saved', () => {
    const { controller } = controllerFor({
      branchPrefix: 'custom',
      branchPrefixCustom: 'feat',
      nativeChatInheritShellEnvironment: undefined
    })

    expect(controller.get()).toMatchObject({
      branchPrefix: 'custom',
      branchPrefixCustom: 'feat',
      nativeChatInheritShellEnvironment: true,
      nativeChatShellEnvironmentVariables: []
    })
  })

  it('writes them through to the host and watches new roots when nesting changes', async () => {
    const { controller, updateSettings, notifyReposChanged } = controllerFor({})

    await controller.update({ branchPrefix: 'none', nestWorkspaces: false })

    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ branchPrefix: 'none', nestWorkspaces: false }),
      expect.anything()
    )
    expect(notifyReposChanged).toHaveBeenCalledTimes(1)
  })

  it('accepts them in settings.update and refuses a bad value', () => {
    expect(
      SettingsUpdate.safeParse({ branchPrefix: 'custom', branchPrefixCustom: 'x' }).success
    ).toBe(true)
    expect(SettingsUpdate.safeParse({ branchPrefix: 'weird' }).success).toBe(false)
  })
})
