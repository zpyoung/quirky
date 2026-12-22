import { createElement } from 'react'
import { act } from 'react-test-renderer'
import { vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountTreeAsync } from '../test-support/mounted-react'
import VoiceSettingsScreen from './voice-settings-screen'
import type { VoiceSettingsOperations } from './voice-settings-operations'

export const LOADED_VOICE_SETTINGS: Awaited<ReturnType<VoiceSettingsOperations['load']>> = {
  enabled: true,
  dictationMode: 'toggle',
  selectedModelId: '',
  dictationHoldToRecord: undefined,
  removeFillerWords: undefined,
  stopAfterSilenceSeconds: undefined,
  dictationTerms: undefined,
  models: []
}

export const neverSettles = () => new Promise<never>(() => {})

export function voiceOperations() {
  return {
    load: vi.fn<VoiceSettingsOperations['load']>().mockResolvedValue(LOADED_VOICE_SETTINGS),
    configure: vi.fn<VoiceSettingsOperations['configure']>(),
    download: vi.fn<VoiceSettingsOperations['download']>(),
    delete: vi.fn<VoiceSettingsOperations['delete']>()
  } satisfies VoiceSettingsOperations
}

/** Makes the next save wait until the test rejects it. */
export function holdSave(operations: ReturnType<typeof voiceOperations>) {
  const save = deferredPromise<never>()
  operations.configure.mockReturnValue(save.promise)
  return async () => {
    await act(async () => {
      save.reject(new Error('Desktop unavailable'))
      await Promise.resolve()
      await Promise.resolve()
    })
  }
}

export async function mountVoiceSettings(operations: VoiceSettingsOperations, focused = true) {
  const onBack = vi.fn()
  const element = (next: VoiceSettingsOperations, nextFocused: boolean) =>
    createElement(VoiceSettingsScreen, { operations: next, focused: nextFocused, onBack })
  const renderer = await mountTreeAsync(element(operations, focused))
  const switchProps = () => renderer.root.findByProps({ testID: 'voice-enabled' }).props
  return {
    switchProps,
    toggle: (value: boolean) =>
      act(async () => {
        switchProps().onValueChange(value)
      }),
    update: (next: VoiceSettingsOperations, nextFocused = true) =>
      act(async () => {
        renderer.update(element(next, nextFocused))
      }),
    text: () => JSON.stringify(renderer.toJSON()),
    spinners: () => renderer.root.findAll((node) => String(node.type) === 'ActivityIndicator')
  }
}
