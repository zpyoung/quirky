// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, onTestFinished, vi } from 'vitest'
import { installAppKeyboardRouter } from '@/lib/app-keyboard-router'
import { getDefaultVoiceSettings } from '../../../../shared/constants'
import { createGlobalSettingsFixture } from '../../../../shared/global-settings-test-fixture'
import { dictationShortcutModeSettings } from '../../../../shared/speech/dictation/dictation-shortcut-mode'
import { useHoldDictationGesture } from './use-hold-dictation-gesture'

installAppKeyboardRouter(window)

function key(type: 'keydown' | 'keyup', init: KeyboardEventInit = {}): void {
  window.dispatchEvent(
    new KeyboardEvent(type, { key: 'e', code: 'KeyE', metaKey: true, cancelable: true, ...init })
  )
}

it.each(['hold', 'auto'] as const)(
  'ends a %s recording on the held modifier release',
  async (mode) => {
    const container = document.createElement('div')
    const root = createRoot(container)
    const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh')
    const now = vi.spyOn(performance, 'now').mockReturnValue(100)
    onTestFinished(() => {
      act(() => root.unmount())
      now.mockRestore()
      ua.mockRestore()
    })
    let recording = false
    let starts = 0
    const settings = createGlobalSettingsFixture({
      voice: {
        ...getDefaultVoiceSettings(),
        enabled: true,
        ...dictationShortcutModeSettings(mode)
      }
    })
    function Recorder(): null {
      useHoldDictationGesture({
        canStartDictation: () => !recording,
        isDictationUnderway: () => recording,
        keybindings: {},
        settings,
        startDictation: () => {
          recording = true
          starts += 1
        },
        stopDictation: () => {
          recording = false
        }
      })
      return null
    }
    await act(async () => root.render(<Recorder />))

    key('keydown')
    expect(recording).toBe(true)
    now.mockReturnValue(450)
    key('keydown', { repeat: true })
    key('keyup', { key: 'Shift', code: 'ShiftLeft' })
    expect(recording).toBe(true)
    key('keyup', { key: 'Meta', code: 'MetaLeft', metaKey: false })
    expect(recording).toBe(false)
    expect(starts).toBe(1)

    key('keydown')
    key('keyup')
    expect(recording).toBe(mode === 'auto')
    if (mode === 'auto') {
      key('keydown')
      key('keyup')
      expect(recording).toBe(false)
      expect(starts).toBe(2)
    }
  }
)
