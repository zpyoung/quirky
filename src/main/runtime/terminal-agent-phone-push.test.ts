import { describe, expect, it } from 'vitest'
import type { AgentPaneChange } from '../agent-hooks/agent-transition-detector'
import type { AgentStatusIpcPayload } from '../../shared/agent-status-ipc-payload'
import type { AgentTransition } from '../../shared/agent-transitions'
import type { NotificationSettings } from '../../shared/notification-settings-types'
import type {
  MobileNotificationDispatchEvent,
  MobileNotificationEvent
} from './runtime-mobile-notification-controller'
import { createNotificationDeliveryService } from '../notifications/notification-delivery-service'
import { TerminalAgentPhonePush } from './terminal-agent-phone-push'

const WT = 'repo-1::/tmp/wt'
const PANE = 'tab-1:11111111-1111-4111-8111-111111111111'

function row(overrides: Partial<AgentStatusIpcPayload> = {}): AgentStatusIpcPayload {
  return {
    state: 'waiting',
    prompt: 'fix the bug',
    agentType: 'claude',
    paneKey: PANE,
    connectionId: null,
    receivedAt: 1,
    stateStartedAt: 5_000,
    toolName: 'Bash',
    toolInput: 'rm -rf build',
    ...overrides
  }
}

function moved(
  transition: AgentTransition | null,
  to: 'done' | 'needs-you' | 'working' | 'rest' = 'needs-you'
): AgentPaneChange {
  return {
    kind: 'moved',
    paneKey: PANE,
    workspace: { worktreeId: WT, sshHostId: null },
    from: 'working',
    to,
    at: 1,
    transition
  }
}

function harness(
  options: {
    settings?: Partial<NotificationSettings>
    muted?: boolean
    hookRow?: AgentStatusIpcPayload | null
  } = {}
) {
  const clock = { now: 10_000 }
  const sent: MobileNotificationDispatchEvent[] = []
  const state = {
    muted: options.muted ?? false,
    hasWindow: false,
    hookRow: options.hookRow ?? row()
  }
  const push = new TerminalAgentPhonePush({
    hasWindow: () => state.hasWindow,
    readNotificationSettings: () => ({
      enabled: true,
      agentTaskComplete: true,
      terminalBell: true,
      suppressWhenFocused: true,
      customSoundId: 'system',
      customSoundPath: null,
      customSoundVolume: 1,
      mutedNotificationSourceIds: [],
      notifyHiddenWorkspaces: true,
      ...options.settings
    }),
    readWorkspaceLabels: () => ({ repoLabel: 'quirky', worktreeLabel: 'feature' }),
    isWorkspaceMuted: () => state.muted,
    readHookRow: () => state.hookRow,
    dispatch: (event) => sent.push(event),
    now: () => clock.now
  })
  return { push, sent, clock, state }
}

const ID = `agent:${encodeURIComponent(WT)}:${encodeURIComponent(PANE)}:5000`

describe('TerminalAgentPhonePush', () => {
  it('pushes an agent that needs input at once, worded as the window', () => {
    const { push, sent } = harness()
    push.observe(moved('needs-input'))
    expect(sent).toEqual([
      {
        type: 'notification',
        source: 'agent-task-complete',
        title: 'quirky / feature - Claude needs input',
        body: 'Using Bash: rm -rf build',
        worktreeId: WT,
        notificationId: ID,
        agentState: 'waiting',
        emittedAt: 10_000
      }
    ])
  })

  it('pushes nothing for a finished or failed turn: those are updates', () => {
    const { push, sent, state } = harness()
    state.hookRow = row({ state: 'done' })
    push.observe(moved('turn-finished', 'done'))
    push.observe(moved('errored', 'done'))
    expect(sent).toEqual([])
  })

  it('stays silent while a window owns the host', () => {
    const { push, sent, state } = harness()
    state.hasWindow = true
    push.observe(moved('needs-input'))
    expect(sent).toEqual([])
  })

  it('collapses a burst in one workspace as the window’s fan-out does', () => {
    const { push, sent } = harness()
    push.observe(moved('needs-input'))
    push.observe(moved('needs-input'))
    expect(sent).toHaveLength(1)
  })

  it('pushes nothing for a prompt, a resume, a rest, or a structured chat’s row', () => {
    const { push, sent, state } = harness()
    push.observe(moved('prompt-submitted', 'working'))
    push.observe(moved(null, 'working'))
    push.observe(moved(null, 'rest'))
    push.observe({
      kind: 'seeded',
      paneKey: PANE,
      workspace: { worktreeId: WT, sshHostId: null },
      phase: 'needs-you',
      at: 1
    })
    state.hookRow = row({ structuredHost: 'owned' })
    push.observe(moved('needs-input'))
    expect(sent).toEqual([])
  })

  it('pushes nothing for a muted workspace', () => {
    const { push, sent } = harness({ muted: true })
    push.observe(moved('needs-input'))
    expect(sent).toEqual([])
  })

  it('marks the push not desktop-allowed when notifications are off', () => {
    const { push, sent } = harness({ settings: { enabled: false } })
    push.observe(moved('needs-input'))
    expect(sent[0]?.desktopAllowed).toBe(false)
  })

  it('sends phones, old ones included, the alert the window’s own request would have', () => {
    const { push, sent } = harness({ settings: { enabled: false } })
    push.observe(moved('needs-input'))
    const fromWindow: MobileNotificationEvent[] = []
    const service = createNotificationDeliveryService({
      readNotificationSettings: () => ({
        enabled: false,
        agentTaskComplete: true,
        terminalBell: true,
        suppressWhenFocused: true,
        customSoundId: 'system',
        customSoundPath: null,
        customSoundVolume: 1,
        mutedNotificationSourceIds: [],
        notifyHiddenWorkspaces: true
      }),
      findActiveWindow: () => null,
      isWindowVisible: () => false,
      isNotificationSupported: () => false,
      dispatchMobileNotification: (event) => fromWindow.push(event),
      readAuthorizationStatus: async () => null,
      recordDeliveryOutcome: () => {},
      deliverNative: () => ({ delivered: false }),
      platform: 'linux',
      now: () => 10_000
    })
    void service.dispatch({
      source: 'agent-task-complete',
      notificationId: sent[0]?.notificationId,
      worktreeId: WT,
      paneKey: PANE,
      repoLabel: 'quirky',
      worktreeLabel: 'feature',
      agentType: 'claude',
      agentState: 'waiting',
      agentPrompt: 'fix the bug',
      agentToolName: 'Bash',
      agentToolInput: 'rm -rf build'
    })
    // The window's request was made with desktop banners off; only that flag differs.
    expect(fromWindow).toEqual([{ ...sent[0], desktopAllowed: false }])
  })
})
