import { createElement, useEffect } from 'react'
import { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountTreeAsync } from '../test-support/mounted-react'
import NotificationsScreen from './notification-settings-screen'
import {
  holdSave,
  LOADED_VOICE_SETTINGS,
  mountVoiceSettings,
  neverSettles,
  voiceOperations
} from './voice-settings.test-fixture'

// the voice code imports the native audio module, which needs Expo's runtime globals
vi.mock('@quirky/expo-two-way-audio', () => ({
  addExpoTwoWayAudioEventListener: () => ({ remove: () => {} }),
  hasNativeSpeech: () => false,
  speechAvailability: () => Promise.resolve({ status: 'unsupported', locale: null }),
  speechDownload: () => Promise.resolve(false),
  speechStart: () => Promise.resolve({ started: false, reason: 'unsupported' }),
  speechFinish: () => Promise.resolve(''),
  speechCancel: () => {},
  speechFeed: () => {}
}))
vi.mock('expo-router', () => ({
  useFocusEffect: (callback: () => void) => useEffect(callback, [callback])
}))
vi.mock('lucide-react-native', () => ({ ChevronLeft: 'Icon', ChevronRight: 'Icon' }))
vi.mock('../components/BottomDrawer', () => ({ BottomDrawer: () => null }))
vi.mock('../components/VoiceModelList', () => ({ VoiceModelList: () => null }))
vi.mock('../dictation/use-dictation-setup-poller', () => ({
  useDictationSetupPoller: ({ refresh }: { refresh: () => Promise<unknown> }) => {
    useEffect(() => {
      void refresh()
    }, [refresh])
    return refresh
  }
}))
const GRANTED = {
  granted: true,
  status: 'granted',
  canAskAgain: true,
  authorizationReflectsUserChoice: true
}
const DENIED = {
  granted: false,
  status: 'undetermined',
  canAskAgain: true,
  authorizationReflectsUserChoice: false
}

type NotificationsProps = Parameters<typeof NotificationsScreen>[0]

async function mountNotifications(operations: NotificationsProps['operations']) {
  const renderer = await mountTreeAsync(
    createElement(NotificationsScreen, { operations, onBack: vi.fn() })
  )
  return {
    switchProps: () => renderer.root.findByProps({ testID: 'notification-enabled' }).props,
    text: () => JSON.stringify(renderer.toJSON())
  }
}

describe('shared settings screen state', () => {
  it('flips the Voice switch before the desktop replies and surfaces a rejected save', async () => {
    const operations = voiceOperations()
    // the reconcile read stays pending, as on a slow desktop
    operations.load
      .mockReset()
      .mockResolvedValueOnce(LOADED_VOICE_SETTINGS)
      .mockImplementation(neverSettles)
    const rejectSave = holdSave(operations)
    const screen = await mountVoiceSettings(operations)
    expect(screen.switchProps().value).toBe(true)
    expect(screen.switchProps().disabled).toBeUndefined()

    await screen.toggle(false)
    expect(screen.switchProps().value).toBe(false)
    expect(screen.switchProps().disabled).toBeUndefined()
    expect(operations.configure).toHaveBeenCalledOnce()

    await rejectSave()
    expect(screen.text()).toContain('Desktop unavailable')
    expect(operations.load).toHaveBeenCalledTimes(2)
  })

  it('shows the spinner, not the error card, while the first voice read is pending', async () => {
    const operations = voiceOperations()
    operations.load.mockReset().mockImplementation(neverSettles)
    const screen = await mountVoiceSettings(operations)
    expect(screen.text()).not.toContain('Failed to load voice settings')
    expect(screen.spinners()).toHaveLength(1)
  })

  it('drops a poll that resolves after a toggle instead of clobbering it', async () => {
    const stalePoll = deferredPromise<typeof LOADED_VOICE_SETTINGS>()
    const operations = voiceOperations()
    operations.load
      .mockResolvedValueOnce(LOADED_VOICE_SETTINGS)
      .mockReturnValueOnce(stalePoll.promise)
    operations.configure.mockImplementation(neverSettles)
    const screen = await mountVoiceSettings({ ...operations })
    expect(screen.switchProps().value).toBe(true)

    // a new operations identity restarts the poller, so a read is in flight below
    await screen.update({ ...operations })
    expect(operations.load).toHaveBeenCalledTimes(2)
    await screen.toggle(false)
    expect(screen.switchProps().value).toBe(false)

    await act(async () => {
      stalePoll.resolve(LOADED_VOICE_SETTINGS)
      await Promise.resolve()
    })
    expect(screen.switchProps().value).toBe(false)
  })

  it('does not enable notifications after denied OS permission', async () => {
    const operations = {
      permission: vi.fn().mockResolvedValue(DENIED),
      preference: vi.fn().mockResolvedValue({ enabled: false }),
      openSettings: vi.fn()
    }
    const screen = await mountNotifications(operations)
    await act(async () => {
      await screen.switchProps().onValueChange(true)
    })
    expect(operations.permission).toHaveBeenLastCalledWith(true)
    expect(operations.preference).toHaveBeenLastCalledWith(false)
    expect(screen.switchProps().value).toBe(false)
    expect(operations.openSettings).not.toHaveBeenCalled()
  })

  it('keeps the notification switch live while the read is pending and after it fails', async () => {
    const preference = deferredPromise<never>()
    const screen = await mountNotifications({
      permission: vi.fn().mockResolvedValue(GRANTED),
      preference: vi.fn().mockReturnValue(preference.promise),
      openSettings: vi.fn()
    })
    expect(screen.switchProps().disabled).toBe(false)

    await act(async () => {
      preference.reject(new Error('storage failed'))
      await Promise.resolve()
    })
    expect(screen.switchProps().disabled).toBe(false)
    expect(screen.text()).toContain('Could not load notification settings')
  })
})
