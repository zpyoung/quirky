import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  getDispatchHandler,
  getNotificationEventHandler,
  getTrustedUIRendererWindowMock,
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

const HOME_WORKTREE_ID = 'repo-1::/work/home'
const LIAISON_PANE_KEY = 'structured-agent-session-liaison:11111111-1111-4111-8111-111111111111'

beforeEach(() => {
  vi.stubEnv('QUIRKY_BACKGROUND_LAUNCH', undefined)
  vi.stubEnv('QUIRKY_E2E_HEADLESS', undefined)
  vi.stubEnv('QUIRKY_E2E_HEADFUL', undefined)
  vi.useFakeTimers()
  resetNotificationDispatchMocks()
})
afterEach(() => vi.unstubAllEnvs())

function registerWithMainWindow(): ReturnType<typeof vi.fn> {
  const webContentsSend = vi.fn()
  getTrustedUIRendererWindowMock.mockReturnValue({
    isDestroyed: () => false,
    isFocused: () => false,
    isMinimized: () => false,
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    webContents: { send: webContentsSend }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration reads only getSettings().notifications, which this stub provides.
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
  return webContentsSend
}

it('opens the exact folder-home chat for an informational stage no-progress notice', async () => {
  const webContentsSend = registerWithMainWindow()
  const worktreeId = 'folder:home'
  await getDispatchHandler()(
    {},
    {
      source: 'workstream-milestone',
      title: 'Stage reported no progress',
      body: 'The signal is still unread.',
      notificationId: 'workstream-unresponsive-ws-1',
      workstreamId: 'ws-1',
      worktreeId,
      surface: 'agent-session',
      paneKey: 'structured-agent-session-owner:11111111-1111-4111-8111-111111111111'
    }
  )
  getNotificationEventHandler('click')()
  expect(webContentsSend).toHaveBeenCalledExactlyOnceWith('ui:focusEditorTab', {
    tabId: 'structured-agent-session-owner',
    worktreeId,
    userInitiated: true
  })
})

describe('workstream decision notification clicks', () => {
  it('opens the workstream dashboard for a batch notice instead of focusing the liaison pane', async () => {
    const webContentsSend = registerWithMainWindow()

    await getDispatchHandler()(
      {},
      {
        source: 'workstream-decisions',
        title: 'Decisions waiting',
        body: '3 decisions need you',
        notificationId: 'workstream-decisions:ws-1',
        worktreeId: HOME_WORKTREE_ID,
        paneKey: LIAISON_PANE_KEY,
        workstreamId: 'ws-1'
      }
    )
    getNotificationEventHandler('click')()

    expect(webContentsSend).toHaveBeenCalledWith('ui:openWorkstreamDashboard', {
      workstreamId: 'ws-1'
    })
    expect(webContentsSend).not.toHaveBeenCalledWith('ui:focusTerminal', expect.anything())
  })

  it('reveals the asking chat for an individual fallback notice', async () => {
    const webContentsSend = registerWithMainWindow()

    await getDispatchHandler()(
      {},
      {
        source: 'pending-ask',
        title: 'Decision needed',
        body: 'Pick one',
        notificationId: 'workstream-decision:d-1',
        worktreeId: HOME_WORKTREE_ID,
        paneKey: LIAISON_PANE_KEY,
        workstreamId: 'ws-1'
      }
    )
    getNotificationEventHandler('click')()

    expect(webContentsSend).toHaveBeenCalledWith('ui:focusEditorTab', {
      tabId: 'structured-agent-session-liaison',
      worktreeId: HOME_WORKTREE_ID,
      userInitiated: true
    })
    expect(webContentsSend).not.toHaveBeenCalledWith('ui:focusTerminal', expect.anything())
  })
})
