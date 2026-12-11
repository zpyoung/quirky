import { describe, expect, it } from 'vitest'
import type { NotificationSettings } from '../../../../shared/notification-settings-types'
import {
  buildCompletedOnboardingNotificationSettings,
  onboardingChatPermissionSetting
} from './use-onboarding-flow-persistence'

describe('onboarding flow persistence', () => {
  it.each([{}, { agentTaskComplete: false, terminalBell: false }])(
    'enables notifications without rewriting current or retired preferences (%j)',
    (legacy) => {
      const notifications: NotificationSettings = {
        enabled: false,
        suppressWhenFocused: false,
        customSoundId: 'two-tone',
        customSoundPath: null,
        customSoundVolume: 60,
        mutedNotificationSourceIds: ['runtime:m4air'],
        notifyHiddenWorkspaces: true,
        ...legacy
      }

      expect(buildCompletedOnboardingNotificationSettings(notifications)).toStrictEqual({
        ...notifications,
        enabled: true
      })
    }
  )

  // Yolo mode says agents run without asking, chats included; a replay left untouched keeps them.
  it('sets new chats from a flipped Yolo mode, keeping a custom mode and an untouched replay', () => {
    const set = (mode: string) => ({ nativeChatPermissionMode: mode })
    expect(onboardingChatPermissionSetting('full-access', false, true)).toEqual(set('ask'))
    expect(onboardingChatPermissionSetting('ask', true, true)).toEqual(set('full-access'))
    expect(onboardingChatPermissionSetting('ask', true, false)).toEqual({})
    expect(onboardingChatPermissionSetting('auto', false, true)).toEqual({})
  })
})
