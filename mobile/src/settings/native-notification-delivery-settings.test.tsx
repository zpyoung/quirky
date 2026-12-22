import { createElement, useEffect } from 'react'
import { act } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountTreeAsync } from '../test-support/mounted-react'
import { NativeNotificationDeliverySettings } from './native-notification-delivery-settings'

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  save: vi.fn(),
  support: { resolved: true, supported: false },
  appState: null as null | ((state: string) => void)
}))
vi.mock('react-native', () => ({
  Text: 'Text',
  AppState: {
    addEventListener: (_event: string, callback: (state: string) => void) => {
      mocks.appState = callback
      return { remove() {} }
    }
  }
}))
vi.mock('expo-router', () => ({
  useFocusEffect: (callback: () => void) => useEffect(callback, [callback])
}))
vi.mock('../notifications/NotificationDeliverySection', () => ({
  NotificationDeliverySection: 'Delivery'
}))
vi.mock('../notifications/notification-delivery-preferences', () => ({
  DEFAULT_NOTIFICATION_DELIVERY: {
    onlyWhenDesktopAway: true,
    sound: true,
    suppressWhileViewing: true
  },
  loadNotificationDeliveryPreferences: mocks.load
}))
vi.mock('../notifications/push-registration', () => ({
  setNotificationDeliveryPreferences: mocks.save
}))
vi.mock('../notifications/use-remote-push-capable-hosts', () => ({
  useRemotePushCapableHosts: () => mocks.support
}))
const preferences = { onlyWhenDesktopAway: false, sound: false, suppressWhileViewing: true }
beforeEach(() => {
  mocks.load.mockReset().mockResolvedValue(preferences)
  mocks.save.mockReset().mockResolvedValue(undefined)
  mocks.support = { resolved: true, supported: false }
})

async function mount(enabled = true) {
  const element = (next: boolean) =>
    createElement(NativeNotificationDeliverySettings, { enabled: next })
  const renderer = await mountTreeAsync(element(enabled))
  return {
    section: () => renderer.root.findByType('Delivery').props,
    text: () => JSON.stringify(renderer.toJSON()),
    update: (next: boolean) => act(async () => renderer.update(element(next)))
  }
}

it('keeps stored controls visible but disabled without consent and explains an old host', async () => {
  const screen = await mount(false)
  expect(screen.section().value).toEqual(preferences)
  expect(screen.section().disabled).toBe(true)
  expect(screen.text()).toContain('Pair an updated desktop')
  await screen.update(true)
  expect(screen.section().disabled).toBe(false)
})

it('disables edits until preferences load, then waits for save and retains the prior value on failure', async () => {
  const load = deferredPromise<typeof preferences>()
  mocks.load.mockReturnValue(load.promise)
  const screen = await mount()
  expect(screen.section().disabled).toBe(true)
  await act(async () => load.resolve(preferences))
  const save = deferredPromise<void>()
  mocks.save.mockReturnValue(save.promise)
  await act(async () => screen.section().onChange({ ...preferences, sound: true }))
  expect(screen.section().disabled).toBe(true)
  await act(async () => save.reject(new Error('storage unavailable')))
  expect(screen.section().value).toEqual(preferences)
  expect(screen.section().disabled).toBe(false)
  expect(screen.text()).toContain('Could not save delivery settings')
})

it('does not claim an upgrade is needed while probing or when a host supports push', async () => {
  mocks.support = { resolved: false, supported: false }
  const screen = await mount()
  expect(screen.text()).not.toContain('Pair an updated desktop')
  mocks.support = { resolved: true, supported: true }
  await screen.update(true)
  expect(screen.text()).not.toContain('Pair an updated desktop')
})

it.each(['resolve', 'reject'])('ignores a pre-save refresh that later %ss', async (outcome) => {
  const screen = await mount()
  const refresh = deferredPromise<typeof preferences>()
  mocks.load.mockReturnValue(refresh.promise)
  await act(async () => mocks.appState!('active'))
  const saved = { ...preferences, sound: true }
  await act(async () => screen.section().onChange(saved))
  await act(async () => {
    if (outcome === 'resolve') {
      refresh.resolve(preferences)
    } else {
      refresh.reject(new Error('old read failed'))
    }
  })
  expect(screen.section().value).toEqual(saved)
  expect(screen.text()).not.toContain('Could not load')
  await act(async () =>
    screen.section().onChange({ ...screen.section().value, suppressWhileViewing: false })
  )
  expect(mocks.save).toHaveBeenLastCalledWith({ ...saved, suppressWhileViewing: false })
})

it('does not refresh while a save is in flight', async () => {
  const screen = await mount()
  const save = deferredPromise<void>()
  mocks.save.mockReturnValue(save.promise)
  await act(async () => screen.section().onChange({ ...preferences, sound: true }))
  await act(async () => mocks.appState!('active'))
  expect(mocks.load).toHaveBeenCalledTimes(1)
  await act(async () => save.resolve())
  expect(screen.section().value.sound).toBe(true)
})
