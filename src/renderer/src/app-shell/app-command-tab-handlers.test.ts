import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/constants'
import { PI_BOLT_AGENT_ID } from '../../../shared/plugins/pi-bolt-agent-id'
import type { TabCommandContext } from './app-command-tab-handlers'

type MockState = {
  state: Record<string, unknown>
  detected: string[] | null
  launchAgent: ReturnType<typeof vi.fn>
  launchChat: ReturnType<typeof vi.fn>
  canLaunch: ReturnType<typeof vi.fn>
  toastError: ReturnType<typeof vi.fn>
}

const mocks = vi.hoisted((): MockState => ({
  state: {},
  detected: ['claude', 'codex'],
  launchAgent: vi.fn(),
  launchChat: vi.fn(),
  canLaunch: vi.fn(() => true),
  toastError: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('../store', () => ({ useAppStore: { getState: () => mocks.state } }))
vi.mock('@/lib/workspace-tab-commands', () => ({
  canDispatchWorkspaceTabCommand: vi.fn(),
  dispatchWorkspaceTabCommand: vi.fn()
}))
vi.mock('@/lib/quick-commands-menu-events', () => ({ TOGGLE_QUICK_COMMANDS_MENU_EVENT: 'toggle' }))
vi.mock('@/lib/client-creation-action-error', () => ({ showClientCreationActionError: vi.fn() }))
vi.mock('@/lib/folder-workspace-runtime-owner', () => ({
  findFolderWorkspaceOwner: vi.fn(),
  getExecutionHostIdForFolderWorkspace: vi.fn()
}))
vi.mock('@/store/selectors', () => ({
  getAllWorktreesFromState: vi.fn(),
  getRepoMapFromState: vi.fn()
}))
vi.mock('../components/sidebar/worktree-delete-state-host-match', () => ({
  getDeleteStateForWorktreeHost: vi.fn()
}))
vi.mock('../components/terminal/terminal-tab-create', () => ({ createNewTerminalTab: vi.fn() }))
vi.mock('@/lib/agent-detection-target-inventory', () => ({
  readDetectedAgentsForWorktree: () => mocks.detected
}))
vi.mock('@/lib/launch-agent-in-new-tab', () => ({ launchAgentInNewTab: mocks.launchAgent }))
vi.mock('@/lib/launch-agent-in-new-tab-check', () => ({ canLaunchAgentInNewTab: mocks.canLaunch }))
vi.mock('@/lib/launch-chat-in-new-tab', () => ({
  launchChatInNewTab: mocks.launchChat,
  chatLaunchRefusalText: (reason: string) => `refused: ${reason}`
}))
vi.mock('../components/agent-tab-launch-context', () => ({
  captureAgentTabLaunchContext: () => ({ groupId: 'group-1', focusIntent: { id: 'focus' } })
}))

import { TAB_COMMAND_FACTORIES } from './app-command-tab-handlers'
import {
  closeChatUnavailableDialog,
  getChatUnavailableDialogState,
  startRefusedChatInTerminal
} from '../components/chat-plugin/chat-unavailable-dialog-store'

function context(floatingWorkspaceFocused = false): TabCommandContext {
  return {
    options: {},
    floatingWorkspaceFocused,
    decline: () => false,
    claim: (_id, run) => {
      run()
      return true
    },
    claimWhen: (_id, action) => action.check() && action.run(),
    requireActiveWorkspace: () => 'wt-1'
  }
}

function runNewAgentChord(
  actionId: 'tab.newAgent' | 'tab.newAgent.codex' | 'tab.newPiBolt',
  floatingWorkspaceFocused = false
): boolean {
  return TAB_COMMAND_FACTORIES[actionId]?.(context(floatingWorkspaceFocused))() ?? false
}

function piBoltDefaultSettings() {
  return {
    settings: {
      defaultTuiAgent: 'codex',
      disabledTuiAgents: [],
      defaultAgentOpensChat: true,
      newChatEngine: { agent: PI_BOLT_AGENT_ID }
    }
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.detected = ['claude', 'codex']
  mocks.launchAgent.mockReturnValue({ surface: { kind: 'local-terminal', tabId: 't' } })
  mocks.launchChat.mockResolvedValue({ kind: 'opened', tabId: 'chat', launch: {} })
  mocks.state = { settings: { defaultTuiAgent: 'codex', disabledTuiAgents: [] } }
})

describe('the new agent tab chord', () => {
  it("opens the default agent in a terminal when Chat isn't the default", () => {
    expect(runNewAgentChord('tab.newAgent')).toBe(true)

    expect(mocks.launchAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: 'codex',
        worktreeId: 'wt-1',
        requestedSurface: 'terminal',
        launchSource: 'shortcut'
      })
    )
    expect(mocks.launchChat).not.toHaveBeenCalled()
  })

  it('opens a chat when Chat is the default agent, with no agent installed needed', () => {
    mocks.state = {
      settings: { defaultTuiAgent: 'codex', disabledTuiAgents: [], defaultAgentOpensChat: true }
    }
    mocks.detected = null

    expect(runNewAgentChord('tab.newAgent')).toBe(true)

    expect(mocks.launchChat).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: 'wt-1', groupId: 'group-1', launchSource: 'shortcut' })
    )
    expect(mocks.launchAgent).not.toHaveBeenCalled()
  })

  it('says why a chat that cannot start here did not, and opens no terminal', async () => {
    mocks.state = {
      settings: { defaultTuiAgent: 'codex', disabledTuiAgents: [], defaultAgentOpensChat: true }
    }
    mocks.launchChat.mockResolvedValue({ kind: 'refused', reason: 'remote-execution-host' })

    runNewAgentChord('tab.newAgent')

    await vi.waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith('refused: remote-execution-host')
    )
    expect(mocks.launchAgent).not.toHaveBeenCalled()
  })

  it('opens an explicit Pi-Bolt chat for the dedicated chord, never a terminal', () => {
    expect(runNewAgentChord('tab.newPiBolt')).toBe(true)

    expect(mocks.launchChat).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreeId: 'wt-1',
        groupId: 'group-1',
        engine: PI_BOLT_AGENT_ID,
        launchSource: 'shortcut'
      })
    )
    expect(mocks.launchAgent).not.toHaveBeenCalled()
  })

  it('opens the Pi-Bolt chat in the floating workspace while it is focused', () => {
    expect(runNewAgentChord('tab.newPiBolt', true)).toBe(true)

    expect(mocks.launchChat).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
        engine: PI_BOLT_AGENT_ID
      })
    )
    expect(mocks.launchAgent).not.toHaveBeenCalled()
  })

  it('names Pi-Bolt explicitly when the default chord defaults to a Pi-Bolt chat', () => {
    mocks.state = piBoltDefaultSettings()
    mocks.detected = null

    expect(runNewAgentChord('tab.newAgent')).toBe(true)

    expect(mocks.launchChat).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: 'wt-1', engine: PI_BOLT_AGENT_ID })
    )
    expect(mocks.launchAgent).not.toHaveBeenCalled()
  })

  it('opens the default Pi-Bolt chat in the floating workspace while it is focused', () => {
    mocks.state = piBoltDefaultSettings()

    expect(runNewAgentChord('tab.newAgent', true)).toBe(true)

    expect(mocks.launchChat).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
        engine: PI_BOLT_AGENT_ID
      })
    )
    expect(mocks.launchAgent).not.toHaveBeenCalled()
  })

  it('says why a refused Pi-Bolt chat did not start, and opens no terminal or other engine', async () => {
    mocks.state = piBoltDefaultSettings()
    mocks.launchChat.mockResolvedValue({ kind: 'refused', reason: 'runtime-capability' })

    expect(runNewAgentChord('tab.newPiBolt')).toBe(true)

    try {
      await vi.waitFor(() =>
        expect(getChatUnavailableDialogState()).toMatchObject({
          status: 'error',
          request: { engine: PI_BOLT_AGENT_ID, worktreeId: 'wt-1' }
        })
      )
      await startRefusedChatInTerminal()
      expect(mocks.launchChat).toHaveBeenCalledTimes(1)
      expect(mocks.launchAgent).not.toHaveBeenCalled()
    } finally {
      closeChatUnavailableDialog()
    }
  })

  it("keeps a per-agent chord on that agent's terminal even when Chat is the default", () => {
    mocks.state = {
      settings: { defaultTuiAgent: 'codex', disabledTuiAgents: [], defaultAgentOpensChat: true }
    }

    runNewAgentChord('tab.newAgent.codex')

    expect(mocks.launchAgent).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'codex', requestedSurface: 'terminal' })
    )
    expect(mocks.launchChat).not.toHaveBeenCalled()
  })
})
