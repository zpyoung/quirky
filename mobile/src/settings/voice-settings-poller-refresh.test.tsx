import { describe, expect, it, vi } from 'vitest'
import {
  holdSave,
  mountVoiceSettings,
  neverSettles,
  voiceOperations
} from './voice-settings.test-fixture'

// Unlike the screen-state suite this runs the real useDictationSetupPoller, so a rejected save's
// recovery is proven to reach the wire.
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
vi.mock('lucide-react-native', () => ({ ChevronLeft: 'Icon', ChevronRight: 'Icon' }))
vi.mock('../components/BottomDrawer', () => ({ BottomDrawer: () => null }))
vi.mock('../components/VoiceModelList', () => ({ VoiceModelList: () => null }))

describe('voice settings poller integration', () => {
  it('reaches the real poller refresh after a rejected save', async () => {
    const operations = voiceOperations()
    const rejectSave = holdSave(operations)
    const screen = await mountVoiceSettings(operations)
    const loadsAfterMount = operations.load.mock.calls.length
    expect(loadsAfterMount).toBeGreaterThan(0)

    await screen.toggle(false)
    await rejectSave()
    expect(operations.load.mock.calls.length).toBe(loadsAfterMount + 1)
  })

  // the poller is gated on focus, so only the initial flag decides this paint
  it('shows the spinner, not the error card, when it mounts before focus lands', async () => {
    const operations = voiceOperations()
    const screen = await mountVoiceSettings(operations, false)

    expect(operations.load).not.toHaveBeenCalled()
    expect(screen.spinners()).toHaveLength(1)
    expect(screen.text()).not.toContain('Failed to load voice settings')
  })

  it('re-shows the spinner when a refocus retries a failed load', async () => {
    const operations = voiceOperations()
    operations.load
      .mockReset()
      .mockRejectedValueOnce(new Error('Desktop unavailable'))
      .mockImplementationOnce(neverSettles)
    const screen = await mountVoiceSettings(operations)
    expect(screen.text()).toContain('Desktop unavailable')
    expect(screen.spinners()).toHaveLength(0)

    await screen.update(operations, false)
    await screen.update(operations, true)
    expect(operations.load.mock.calls.length).toBe(2)
    expect(screen.spinners()).toHaveLength(1)
    expect(screen.text()).not.toContain('Desktop unavailable')
  })

  it('drops the recovery read once the screen is no longer focused', async () => {
    const operations = voiceOperations()
    const rejectSave = holdSave(operations)
    const screen = await mountVoiceSettings(operations)
    await screen.toggle(false)
    await screen.update(operations, false)
    const loadsBeforeRejection = operations.load.mock.calls.length

    await rejectSave()
    expect(operations.load.mock.calls.length).toBe(loadsBeforeRejection)
  })
})
