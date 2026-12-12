import './runtime-client-settings-host-owned.spec'
import './runtime-client-settings-minimax-projection.spec'
import './runtime-client-settings-linear-team-projection.spec'
import './runtime-client-settings-source-control-projection.spec'
import './runtime-client-settings-terminal-copy-projection.spec'
import { describe, expect, it, vi } from 'vitest'
import { RuntimeClientSettingsController } from './runtime-client-settings'
import { createGlobalSettingsFixture } from '../../shared/global-settings-test-fixture'
import type { GlobalSettings } from '../../shared/global-settings-types'

describe('RuntimeClientSettingsController native chat share switches', () => {
  function controllerFor(settings: Partial<GlobalSettings>) {
    const state = { ...createGlobalSettingsFixture({ workspaceDir: '/w' }), ...settings }
    const updateSettings = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only getSettings and updateSettings are reachable from get() and update().
    const controller = new RuntimeClientSettingsController({
      getSettings: () => state,
      updateSettings
    } as never)
    return { controller, updateSettings }
  }

  it('publishes the unshared list to paired clients when the host has one', () => {
    const { controller } = controllerFor({ nativeChatUnsharedSkills: ['/a/SKILL.md'] })
    expect(controller.get().nativeChatUnsharedSkills).toEqual(['/a/SKILL.md'])
  })

  it('sends no key when the host has no list', () => {
    const { controller } = controllerFor({ nativeChatUnsharedSkills: undefined })
    expect(controller.get()).not.toHaveProperty('nativeChatUnsharedSkills')
  })

  it('writes a paired client update through to the host settings', async () => {
    const { controller, updateSettings } = controllerFor({})
    await controller.update({ nativeChatUnsharedSkills: ['/a/SKILL.md'] })
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ nativeChatUnsharedSkills: ['/a/SKILL.md'] }),
      expect.anything()
    )
  })
})

describe('RuntimeClientSettingsController Work detail', () => {
  function controllerFor(settings: Partial<GlobalSettings>) {
    const state = { ...createGlobalSettingsFixture({ workspaceDir: '/w' }), ...settings }
    const updateSettings = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only getSettings and updateSettings are reachable from get() and update().
    const controller = new RuntimeClientSettingsController({
      getSettings: () => state,
      updateSettings
    } as never)
    return { controller, updateSettings }
  }

  it('always projects a value, so clients can tell this host stores it', () => {
    expect(controllerFor({}).controller.get().nativeChatWorkDetail).toBe('compact')
    expect(
      controllerFor({ nativeChatAppearance: { workDetail: 'detailed' } }).controller.get()
        .nativeChatWorkDetail
    ).toBe('detailed')
  })

  it('merges only Work detail into the stored chat appearance', async () => {
    const { controller, updateSettings } = controllerFor({
      nativeChatAppearance: { fontSize: 16, width: 'wide' }
    })
    await controller.update({ nativeChatWorkDetail: 'detailed' })
    const [written] = updateSettings.mock.calls[0] ?? []
    expect(written).toEqual(
      expect.objectContaining({
        nativeChatAppearance: { fontSize: 16, width: 'wide', workDetail: 'detailed' }
      })
    )
    expect(written).not.toHaveProperty('nativeChatWorkDetail')
  })
})
