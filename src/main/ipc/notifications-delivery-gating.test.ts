import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  getAllWindowsMock,
  getDispatchHandler,
  getOpenSystemSettingsHandler,
  handleMock,
  notificationCtorMock,
  notificationIsSupportedMock,
  notificationShowMock,
  readAuthorizationStatusMock,
  removeHandlerMock,
  resetNotificationDispatchMocks,
  shellOpenExternalMock
} from './notifications-test-harness'

vi.mock('electron', async () =>
  (await import('./notifications-test-harness')).createElectronModuleMock()
)

vi.mock('./notification-authorization-status', async () =>
  (await import('./notifications-test-harness')).createNotificationAuthorizationModuleMock()
)

vi.mock('./ui', async () =>
  (await import('./notifications-test-harness')).createTrustedUIRendererModuleMock()
)

vi.mock('../tray/system-tray', async () =>
  (await import('./notifications-test-harness')).createSystemTrayModuleMock()
)

import { registerNotificationHandlers } from './notifications'

describe('registerNotificationHandlers', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-28T16:00:00Z'))
    resetNotificationDispatchMocks()
  })

  it('registers the IPC handler', async () => {
    registerNotificationHandlers({
      getUI: () => ({}),
      getSettings: () => ({
        notifications: {
          enabled: true,
          agentTaskComplete: true,
          terminalBell: true,
          suppressWhenFocused: true
        }
      })
    } as never)

    expect(removeHandlerMock).toHaveBeenCalledWith('notifications:dispatch')
    expect(handleMock).toHaveBeenCalledWith('notifications:dispatch', expect.any(Function))
  })

  it('opens the current macOS app notification settings entry', async () => {
    const originalPlatform = process.platform
    const originalBundleId = process.env.QUIRKY_DEV_MACOS_BUNDLE_ID
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    process.env.QUIRKY_DEV_MACOS_BUNDLE_ID = 'com.zpyoung.quirky.dev.fb5a47066f08'
    try {
      registerNotificationHandlers({
        getUI: () => ({}),
        getSettings: () => ({
          notifications: {
            enabled: true,
            agentTaskComplete: true,
            terminalBell: true,
            suppressWhenFocused: true
          }
        })
      } as never)

      const handler = getOpenSystemSettingsHandler()
      handler({})

      expect(shellOpenExternalMock).toHaveBeenCalledWith(
        'x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=com.zpyoung.quirky.dev.fb5a47066f08'
      )
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
      if (originalBundleId === undefined) {
        delete process.env.QUIRKY_DEV_MACOS_BUNDLE_ID
      } else {
        process.env.QUIRKY_DEV_MACOS_BUNDLE_ID = originalBundleId
      }
    }
  })

  it('opens Windows notification settings', async () => {
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    try {
      registerNotificationHandlers({
        getUI: () => ({}),
        getSettings: () => ({
          notifications: {
            enabled: true,
            agentTaskComplete: true,
            terminalBell: true,
            suppressWhenFocused: true
          }
        })
      } as never)

      const handler = getOpenSystemSettingsHandler()
      handler({})

      expect(shellOpenExternalMock).toHaveBeenCalledWith('ms-settings:notifications')
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    }
  })

  it('suppresses notifications when disabled in settings', async () => {
    registerNotificationHandlers({
      getUI: () => ({}),
      getSettings: () => ({
        notifications: {
          enabled: false,
          agentTaskComplete: true,
          terminalBell: true,
          suppressWhenFocused: true
        }
      })
    } as never)

    const handler = getDispatchHandler()
    expect(await handler({}, { source: 'agent-task-complete', agentState: 'blocked' })).toEqual({
      delivered: false,
      reason: 'disabled'
    })
    expect(notificationCtorMock).not.toHaveBeenCalled()
  })

  it('suppresses active-worktree notifications while Quirky is focused', async () => {
    getAllWindowsMock.mockReturnValue([
      {
        isDestroyed: () => false,
        isFocused: () => true
      } as never
    ])

    registerNotificationHandlers({
      getUI: () => ({}),
      getSettings: () => ({
        notifications: {
          enabled: true,
          agentTaskComplete: true,
          terminalBell: true,
          suppressWhenFocused: true
        }
      })
    } as never)

    const handler = getDispatchHandler()
    expect(
      await handler(
        {},
        { source: 'agent-task-complete', agentState: 'blocked', isActiveWorktree: true }
      )
    ).toEqual({
      delivered: false,
      reason: 'suppressed-focus'
    })
    expect(notificationCtorMock).not.toHaveBeenCalled()
  })

  it('never alerts for an update, whatever the settings: a finished agent or a terminal bell', async () => {
    registerNotificationHandlers({
      getUI: () => ({}),
      getSettings: () => ({
        notifications: {
          enabled: true,
          agentTaskComplete: true,
          terminalBell: true,
          suppressWhenFocused: true
        }
      })
    } as never)

    const handler = getDispatchHandler()
    for (const update of [
      { source: 'agent-task-complete', agentState: 'done' },
      { source: 'agent-task-complete' },
      { source: 'terminal-bell' }
    ]) {
      expect(await handler({}, update)).toEqual({ delivered: false, reason: 'source-disabled' })
    }
    expect(notificationCtorMock).not.toHaveBeenCalled()
  })

  it('deduplicates repeated notifications for the same worktree', async () => {
    registerNotificationHandlers({
      getUI: () => ({}),
      getSettings: () => ({
        notifications: {
          enabled: true,
          agentTaskComplete: true,
          terminalBell: true,
          suppressWhenFocused: false
        }
      })
    } as never)

    const handler = getDispatchHandler()
    expect(await handler({}, { source: 'pending-ask', worktreeId: 'repo::wt1' })).toEqual({
      delivered: true
    })
    expect(await handler({}, { source: 'pending-ask', worktreeId: 'repo::wt1' })).toEqual({
      delivered: false,
      reason: 'cooldown'
    })

    vi.advanceTimersByTime(5001)

    expect(await handler({}, { source: 'pending-ask', worktreeId: 'repo::wt1' })).toEqual({
      delivered: true
    })
    expect(notificationShowMock).toHaveBeenCalledTimes(2)
  })

  it('bounds notification cooldown keys during unique worktree bursts', async () => {
    notificationIsSupportedMock.mockReturnValue(false)
    registerNotificationHandlers({
      getUI: () => ({}),
      getSettings: () => ({
        notifications: {
          enabled: true,
          agentTaskComplete: true,
          terminalBell: true,
          suppressWhenFocused: false
        }
      })
    } as never)

    const handler = getDispatchHandler()
    for (let i = 0; i < 75; i++) {
      expect(await handler({}, { source: 'pending-ask', worktreeId: `repo::wt-${i}` })).toEqual({
        delivered: false,
        reason: 'not-supported'
      })
    }

    expect(await handler({}, { source: 'pending-ask', worktreeId: 'repo::wt-0' })).toEqual({
      delivered: false,
      reason: 'not-supported'
    })
    expect(await handler({}, { source: 'pending-ask', worktreeId: 'repo::wt-74' })).toEqual({
      delivered: false,
      reason: 'cooldown'
    })
    expect(notificationCtorMock).not.toHaveBeenCalled()
  })

  it('deduplicates an agent alert and a pending ask for the same worktree', async () => {
    registerNotificationHandlers({
      getUI: () => ({}),
      getSettings: () => ({
        notifications: {
          enabled: true,
          agentTaskComplete: true,
          terminalBell: true,
          suppressWhenFocused: false
        }
      })
    } as never)

    const handler = getDispatchHandler()

    expect(
      await handler(
        {},
        { source: 'agent-task-complete', agentState: 'blocked', worktreeId: 'repo::wt1' }
      )
    ).toEqual({
      delivered: true
    })
    expect(await handler({}, { source: 'pending-ask', worktreeId: 'repo::wt1' })).toEqual({
      delivered: false,
      reason: 'cooldown'
    })
    expect(notificationShowMock).toHaveBeenCalledTimes(1)
  })

  it('skips native delivery and reports blocked-by-system when macOS would swallow it', async () => {
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    try {
      registerNotificationHandlers({
        getUI: () => ({}),
        getSettings: () => ({
          notifications: {
            enabled: true,
            agentTaskComplete: true,
            terminalBell: true,
            suppressWhenFocused: false
          }
        })
      } as never)
      readAuthorizationStatusMock.mockResolvedValue('denied')

      const handler = getDispatchHandler()
      expect(await handler({}, { source: 'agent-task-complete', agentState: 'blocked' })).toEqual({
        delivered: false,
        reason: 'blocked-by-system'
      })
      // Why: a swallowed native notification would still pile up in the
      // Notification Center delivered list — skip creating it entirely.
      expect(notificationCtorMock).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    }
  })

  it('does not cooldown explicit test notifications', async () => {
    registerNotificationHandlers({
      getUI: () => ({}),
      getSettings: () => ({
        notifications: {
          enabled: true,
          agentTaskComplete: true,
          terminalBell: true,
          suppressWhenFocused: false
        }
      })
    } as never)

    const handler = getDispatchHandler()

    expect(await handler({}, { source: 'test' })).toEqual({ delivered: true })
    expect(await handler({}, { source: 'test' })).toEqual({ delivered: true })
    expect(notificationShowMock).toHaveBeenCalledTimes(2)
  })
})
