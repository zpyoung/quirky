import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  activateAndRevealWorkspace: vi.fn(),
  activateTabAndFocusPane: vi.fn(),
  activateTerminalTabOnOwner: vi.fn(),
  activateStructuredAgentSessionTab: vi.fn(),
  activateAiVaultStructuredSession: vi.fn(async () => true),
  openAvatarTab: vi.fn(),
  toastError: vi.fn(),
  folderWorkspaces: [] as { id: string; folderPath: string }[]
}))

vi.mock('@/lib/worktree-activation', () => ({
  activateAndRevealWorkspace: mocks.activateAndRevealWorkspace
}))
vi.mock('@/lib/activate-tab-and-focus-pane', () => ({
  activateTabAndFocusPane: mocks.activateTabAndFocusPane
}))
vi.mock('@/lib/terminal-tab-owner-activation', () => ({
  activateTerminalTabOnOwner: mocks.activateTerminalTabOnOwner
}))

vi.mock('@/lib/structured-agent-session-tab-activation', () => ({
  activateStructuredAgentSessionTab: mocks.activateStructuredAgentSessionTab
}))

vi.mock('@/lib/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession: mocks.activateAiVaultStructuredSession
}))
vi.mock('../avatar/open-avatar-tab', () => ({ openAvatarTab: mocks.openAvatarTab }))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('@/i18n/i18n', () => ({ translate: (_key: string, fallback: string) => fallback }))
vi.mock('@/store', () => ({
  useAppStore: { getState: () => ({ folderWorkspaces: mocks.folderWorkspaces }) }
}))

import { revealDashboardAgent } from './reveal-dashboard-agent'

const args = {
  repoId: 'repo-1',
  worktreeId: 'wt-1',
  executionHostId: 'runtime:env-1' as const,
  tabId: 'web-terminal-host-tab',
  leafId: '11111111-1111-4111-8111-111111111111'
}

describe('revealDashboardAgent', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.folderWorkspaces = []
  })

  it("focuses the card's own tab on the workspace's owner", () => {
    mocks.activateAndRevealWorkspace.mockReturnValue(true)

    expect(revealDashboardAgent(args)).toBe(true)

    expect(mocks.activateTerminalTabOnOwner).toHaveBeenCalledWith('wt-1', args.tabId, args.leafId)
    expect(mocks.activateTabAndFocusPane).toHaveBeenCalledWith(args.tabId, args.leafId, {
      flashFocusedPane: true
    })
    // Why: the owner call captures the visible tab, so it must follow the local activation.
    expect(mocks.activateTabAndFocusPane.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.activateTerminalTabOnOwner.mock.invocationCallOrder[0]
    )
  })

  it('opens the WRK-37 reviewer chat instead of selecting the builder terminal', () => {
    mocks.activateAndRevealWorkspace.mockReturnValue(true)
    mocks.activateStructuredAgentSessionTab.mockReturnValueOnce(true)
    const chatArgs = { ...args, tabId: 'agent-session:wrk-37-reviewer', leafId: null }

    expect(revealDashboardAgent(chatArgs)).toBe(true)
    expect(mocks.activateStructuredAgentSessionTab).toHaveBeenCalledWith({
      worktreeId: 'wt-1',
      tabId: chatArgs.tabId,
      target: { kind: 'environment', environmentId: 'env-1' }
    })
    expect(mocks.activateTabAndFocusPane).not.toHaveBeenCalled()
    expect(mocks.activateTerminalTabOnOwner).not.toHaveBeenCalled()
  })

  it('touches no tab when the workspace cannot be revealed', () => {
    mocks.activateAndRevealWorkspace.mockReturnValue(false)

    expect(revealDashboardAgent(args)).toBe(false)

    expect(mocks.activateTerminalTabOnOwner).not.toHaveBeenCalled()
    expect(mocks.activateTabAndFocusPane).not.toHaveBeenCalled()
  })

  // rounds/22/evidence/board-chat-card.yml: Done column, "Avatar" card, "Chat · Claude claude-sonnet-5-6"
  it('opens the avatar tab for the Avatar chat card instead of switching to its hidden home', () => {
    mocks.folderWorkspaces = [{ id: 'avatar-home', folderPath: '/profile/fork-avatar/home' }]

    expect(
      revealDashboardAgent({
        repoId: 'avatar',
        worktreeId: 'folder:avatar-home',
        tabId: 'structured-agent-session-avatar-wrk-35',
        leafId: null,
        chat: true
      })
    ).toBe(true)

    expect(mocks.openAvatarTab).toHaveBeenCalledTimes(1)
    expect(mocks.activateAndRevealWorkspace).not.toHaveBeenCalled()
    expect(mocks.activateStructuredAgentSessionTab).not.toHaveBeenCalled()
  })

  it("keeps opening a bot home's chat in its own workspace", () => {
    mocks.folderWorkspaces = [{ id: 'bot-home', folderPath: '/profile/fork-bots/homes/scout' }]
    mocks.activateAndRevealWorkspace.mockReturnValue(true)
    mocks.activateStructuredAgentSessionTab.mockReturnValueOnce(true)

    revealDashboardAgent({
      repoId: 'bots',
      worktreeId: 'folder:bot-home',
      tabId: 'structured-agent-session-scout-home',
      leafId: null,
      chat: true
    })

    expect(mocks.openAvatarTab).not.toHaveBeenCalled()
    expect(mocks.activateAndRevealWorkspace).toHaveBeenCalledWith('folder:bot-home', undefined)
  })

  // rounds/24: the WRK-37 reviewer Codex works in a chat this window has no tab for
  it('opens a chat whose tab this window lacks by its session, never as a terminal', () => {
    mocks.activateAndRevealWorkspace.mockReturnValue(true)
    mocks.activateStructuredAgentSessionTab.mockReturnValueOnce(false)

    expect(
      revealDashboardAgent({
        ...args,
        tabId: 'structured-agent-session-wrk-37-reviewer:history-1',
        leafId: null,
        chat: true
      })
    ).toBe(true)

    expect(mocks.activateAiVaultStructuredSession).toHaveBeenCalledWith(
      { structuredSession: { sessionId: 'wrk-37-reviewer', workspaceId: 'wt-1' } },
      undefined,
      { kind: 'environment', environmentId: 'env-1' }
    )
    expect(mocks.activateTabAndFocusPane).not.toHaveBeenCalled()
    expect(mocks.activateTerminalTabOnOwner).not.toHaveBeenCalled()
  })

  it('says so when a chat card names no session it can reopen', () => {
    mocks.activateAndRevealWorkspace.mockReturnValue(true)
    mocks.activateStructuredAgentSessionTab.mockReturnValueOnce(false)

    expect(revealDashboardAgent({ ...args, chat: true })).toBe(true)

    expect(mocks.toastError).toHaveBeenCalledWith("This agent's chat can't be opened here.")
    expect(mocks.activateTabAndFocusPane).not.toHaveBeenCalled()
    expect(mocks.activateTerminalTabOnOwner).not.toHaveBeenCalled()
  })
})
