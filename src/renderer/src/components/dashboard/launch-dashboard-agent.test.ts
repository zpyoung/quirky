import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'

const mocks = vi.hoisted(() => ({
  getKnownWorktreeById: vi.fn(),
  setActiveWorktree: vi.fn(),
  launchAgentInNewTab: vi.fn(),
  openChatTab: vi.fn(),
  listRunnableChatEngines: vi.fn(),
  getExecutionHostIdForWorktree: vi.fn(),
  settings: null as unknown
}))

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      settings: mocks.settings,
      getKnownWorktreeById: mocks.getKnownWorktreeById,
      setActiveWorktree: mocks.setActiveWorktree
    })
  }
}))
vi.mock('@/lib/launch-agent-in-new-tab', () => ({
  launchAgentInNewTab: mocks.launchAgentInNewTab
}))
vi.mock('@/lib/launch-chat-in-new-tab', () => ({
  openChatTab: mocks.openChatTab
}))
vi.mock('@/lib/runnable-chat-engines', () => ({
  listRunnableChatEngines: mocks.listRunnableChatEngines
}))
vi.mock('@/lib/worktree-runtime-owner', () => ({
  getExecutionHostIdForWorktree: mocks.getExecutionHostIdForWorktree
}))

import { launchDashboardAgent } from './launch-dashboard-agent'

describe('launchDashboardAgent', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.settings = null
    mocks.getExecutionHostIdForWorktree.mockReturnValue('ssh:docs')
    mocks.getKnownWorktreeById.mockReturnValue({ id: 'folder:docs' })
    mocks.launchAgentInNewTab.mockReturnValue({
      surface: { kind: 'local-terminal', tabId: 'tab-1' }
    })
    mocks.openChatTab.mockReturnValue({
      kind: 'opened',
      tabId: 'chat-tab-1',
      launch: { surface: { kind: 'local-chat', tabId: 'chat-tab-1' } }
    })
    mocks.listRunnableChatEngines.mockReturnValue([PI_BOLT_AGENT_ID])
  })

  it('activates a folder or git workspace on its execution host before launching', () => {
    expect(launchDashboardAgent({ worktreeId: 'folder:docs', agent: 'codex' })).toBe(true)
    expect(mocks.getKnownWorktreeById).toHaveBeenCalledWith('folder:docs', 'ssh:docs')
    expect(mocks.setActiveWorktree).toHaveBeenCalledWith('folder:docs', 'ssh:docs')
    expect(mocks.launchAgentInNewTab).toHaveBeenCalledWith({
      requestId: expect.any(String),
      agent: 'codex',
      worktreeId: 'folder:docs',
      launchSource: 'unknown'
    })
    expect(mocks.openChatTab).not.toHaveBeenCalled()
  })

  it('opens Pi-Bolt as a chat in the owning workspace, never as a terminal', () => {
    const launched = launchDashboardAgent({
      worktreeId: 'folder:docs',
      agent: 'chat',
      engine: PI_BOLT_AGENT_ID,
      executionHostId: 'ssh:docs',
      launchOverrides: { model: 'pi-model', optionValues: { effort: 'high' } }
    })

    expect(launched).toBe(true)
    expect(mocks.setActiveWorktree).toHaveBeenCalledWith('folder:docs', 'ssh:docs')
    expect(mocks.openChatTab).toHaveBeenCalledWith(
      {
        worktreeId: 'folder:docs',
        engine: PI_BOLT_AGENT_ID,
        selectedExecutionHostId: 'ssh:docs',
        launchOverrides: { model: 'pi-model', optionValues: { effort: 'high' } },
        launchSource: 'unknown'
      },
      { engine: PI_BOLT_AGENT_ID }
    )
    expect(mocks.launchAgentInNewTab).not.toHaveBeenCalled()
  })

  it('refuses Pi-Bolt when its host cannot run it, without switching workspace', () => {
    mocks.listRunnableChatEngines.mockReturnValue(['claude'])

    expect(
      launchDashboardAgent({
        worktreeId: 'folder:docs',
        agent: 'chat',
        engine: PI_BOLT_AGENT_ID
      })
    ).toBe(false)
    expect(mocks.setActiveWorktree).not.toHaveBeenCalled()
    expect(mocks.openChatTab).not.toHaveBeenCalled()
    expect(mocks.launchAgentInNewTab).not.toHaveBeenCalled()
  })

  it('refuses a chat pick for any other engine', () => {
    expect(
      launchDashboardAgent({
        worktreeId: 'folder:docs',
        agent: 'chat',
        engine: 'other-p0123456789'
      })
    ).toBe(false)
    expect(mocks.openChatTab).not.toHaveBeenCalled()
    expect(mocks.launchAgentInNewTab).not.toHaveBeenCalled()
  })

  it('refuses Pi-Bolt when the Chat setting is off', () => {
    mocks.settings = { chatPluginEnabled: false }

    expect(
      launchDashboardAgent({
        worktreeId: 'folder:docs',
        agent: 'chat',
        engine: PI_BOLT_AGENT_ID
      })
    ).toBe(false)
    expect(mocks.openChatTab).not.toHaveBeenCalled()
    expect(mocks.launchAgentInNewTab).not.toHaveBeenCalled()
  })
})
