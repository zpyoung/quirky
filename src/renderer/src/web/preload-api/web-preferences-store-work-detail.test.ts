// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveNativeChatWorkDetail } from '../../../../shared/native-chat-appearance-settings'
import { mergeSettings } from './web-preference-normalization'
import { getStoredSettings, syncRuntimeBackedSettings } from './web-preferences-store'

const mocks = vi.hoisted(() => ({
  callRuntimeResult: vi.fn(),
  state: {
    activeEnvironment: null,
    nativeChatWorkDetailRuntime: { environmentId: 'env-1', value: 'compact' as const }
  }
}))

vi.mock('./web-runtime-session', () => ({
  webRuntimeState: mocks.state,
  requireActiveEnvironmentOrNull: () => ({ id: 'env-1' })
}))
vi.mock('./web-runtime-calls', () => ({ callRuntimeResult: mocks.callRuntimeResult }))

beforeEach(() => {
  localStorage.clear()
  mocks.callRuntimeResult.mockReset()
})

describe('a Work detail change on a host that stores it', () => {
  it("shows the host's value when the host does not take the change", async () => {
    mocks.callRuntimeResult.mockRejectedValue(new Error('settings.update refused'))
    const update = { nativeChatAppearance: { workDetail: 'detailed' as const } }
    const localNext = mergeSettings(getStoredSettings(), update)

    const shown = await syncRuntimeBackedSettings(update, localNext)

    expect(mocks.callRuntimeResult).toHaveBeenCalledWith(
      'settings.update',
      { nativeChatWorkDetail: 'detailed' },
      expect.any(Number)
    )
    expect(resolveNativeChatWorkDetail(shown.nativeChatAppearance)).toBe('compact')
    expect(resolveNativeChatWorkDetail(getStoredSettings().nativeChatAppearance)).toBe('compact')
  })
})
