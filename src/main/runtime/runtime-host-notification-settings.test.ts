import { describe, expect, it } from 'vitest'
import { getDefaultSettings } from '../../shared/constants'
import { SettingsUpdate } from '../../shared/rpc-contract/client-settings-params'
import { RuntimeClientSettingsController } from './runtime-client-settings'
import {
  RuntimeMobileNotificationController,
  type MobileNotificationDispatchEvent,
  type MobileNotificationEvent
} from './runtime-mobile-notification-controller'

describe('host-owned notification settings', () => {
  it('changes alert delivery and reconnect replay without changing desktop preferences', async () => {
    let saved = getDefaultSettings('/tmp')
    const desktopNotifications = { ...saved.notifications, enabled: false }
    saved = { ...saved, notifications: desktopNotifications }
    const settings = new RuntimeClientSettingsController({
      getSettings: () => saved,
      updateSettings: (updates) => {
        saved = { ...saved, ...updates }
        return saved
      }
    })
    const phones = new RuntimeMobileNotificationController(() => saved.hostNotifications)
    const live: MobileNotificationEvent[] = []
    phones.onDispatched((event) => live.push(event))
    const request: MobileNotificationDispatchEvent = {
      type: 'notification',
      source: 'agent-task-complete',
      agentState: 'blocked',
      notificationId: 'awaiting-permission',
      title: 'Needs input',
      body: 'Permission requested'
    }
    const news: MobileNotificationDispatchEvent = {
      type: 'notification',
      source: 'plugin',
      notificationId: 'other-alert',
      title: 'Review ready',
      body: 'Check the review'
    }

    expect(settings.get().hostNotifications).toEqual({ enabled: true, agentNeedsInput: true })
    phones.dispatch(request)
    await settings.update(SettingsUpdate.parse({ hostNotifications: { agentNeedsInput: false } }))
    phones.dispatch({ ...request, notificationId: 'disabled-request' })
    phones.dispatch(news)
    expect(live.map((event) => event.notificationId)).toEqual([
      'awaiting-permission',
      'other-alert'
    ])
    expect(phones.getMissedSince(0).map((event) => event.notificationId)).toEqual(['other-alert'])

    await settings.update(SettingsUpdate.parse({ hostNotifications: { enabled: false } }))
    phones.dispatch({ ...news, notificationId: 'disabled-news' })
    phones.dismiss('awaiting-permission')
    expect(live.map((event) => [event.type, event.notificationId])).toEqual([
      ['notification', 'awaiting-permission'],
      ['notification', 'other-alert'],
      ['dismiss', 'awaiting-permission']
    ])
    expect(phones.getMissedSince(0).map((event) => event.type)).toEqual(['dismiss'])
    expect(settings.get().hostNotifications).toEqual({ enabled: false, agentNeedsInput: false })
    expect(saved.notifications).toEqual(desktopNotifications)
    expect(settings.get()).not.toHaveProperty('notifications')
  })

  it('rejects desktop-only notification fields in a server update', () => {
    expect(
      SettingsUpdate.safeParse({ hostNotifications: { enabled: true, customSoundId: 'system' } })
        .success
    ).toBe(false)
  })
})
