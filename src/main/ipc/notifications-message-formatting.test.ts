import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  getDispatchHandler,
  notificationCtorMock,
  notificationShowMock,
  resetNotificationDispatchMocks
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
  function expectedNativeNotificationOptions<T extends Record<string, unknown>>(
    options: T
  ): T & { sound?: string } {
    return process.platform === 'darwin' ? { ...options, sound: 'default' } : options
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-28T16:00:00Z'))
    resetNotificationDispatchMocks()
  })

  it('delivers a notification when the event is allowed', async () => {
    registerNotificationHandlers({
      getSettings: () => ({
        notifications: {
          enabled: true,
          agentTaskComplete: true,
          terminalBell: false,
          suppressWhenFocused: true
        }
      })
    } as never)

    const handler = getDispatchHandler()
    expect(
      await handler(
        {},
        {
          source: 'pending-ask',
          title: 'Pending question in feat/notis',
          body: 'Waiting for your answer.'
        }
      )
    ).toEqual({ delivered: true })
    expect(notificationCtorMock).toHaveBeenCalledWith(
      expectedNativeNotificationOptions({
        title: 'Pending question in feat/notis',
        body: 'Waiting for your answer.'
      })
    )
    expect(notificationShowMock).toHaveBeenCalledTimes(1)
  })

  it('formats a blocked agent snapshot as needing input', async () => {
    registerNotificationHandlers({
      getSettings: () => ({
        notifications: {
          enabled: true,
          agentTaskComplete: true,
          terminalBell: false,
          suppressWhenFocused: false
        }
      })
    } as never)

    const handler = getDispatchHandler()
    expect(
      await handler(
        {},
        {
          source: 'agent-task-complete',
          worktreeId: 'repo::wt1',
          worktreeLabel: 'feat/notis',
          agentType: 'claude',
          agentState: 'blocked',
          agentLastAssistantMessage: 'Please approve the command.'
        }
      )
    ).toEqual({ delivered: true })

    expect(notificationCtorMock).toHaveBeenNthCalledWith(
      1,
      expectedNativeNotificationOptions({
        title: 'feat/notis - Claude needs input',
        body: 'Please approve the command.'
      })
    )
  })

  it.each([
    { agentState: 'blocked', expected: 'feat/notis - Claude needs input' },
    { agentState: 'waiting', expected: 'feat/notis - Claude needs input' }
  ] as const)('titles agentState $agentState as needing input', async (scenario) => {
    registerNotificationHandlers({
      getSettings: () => ({
        notifications: {
          enabled: true,
          agentTaskComplete: true,
          terminalBell: false,
          suppressWhenFocused: true
        }
      })
    } as never)

    const handler = getDispatchHandler()
    await handler(
      {},
      {
        source: 'agent-task-complete',
        worktreeLabel: 'feat/notis',
        agentType: 'claude',
        ...(scenario.agentState ? { agentState: scenario.agentState } : {}),
        agentLastAssistantMessage: 'Ran the suite.'
      }
    )

    expect(notificationCtorMock).toHaveBeenCalledWith(
      expectedNativeNotificationOptions({ title: scenario.expected, body: 'Ran the suite.' })
    )
  })
})
