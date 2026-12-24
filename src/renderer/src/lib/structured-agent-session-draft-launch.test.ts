import { beforeEach, describe, expect, it, vi } from 'vitest'

type MockState = {
  state: {
    unifiedTabsByWorktree: Record<string, unknown[]>
    groupsByWorktree: Record<string, unknown[]>
    activeWorktreeId: string
    activeGroupIdByWorktree: Record<string, string>
    setTabCustomTitle: ReturnType<typeof vi.fn>
    setTabColor: ReturnType<typeof vi.fn>
    pinTab: ReturnType<typeof vi.fn>
    closeUnifiedTab: ReturnType<typeof vi.fn>
  }
  restoreDraft: ReturnType<typeof vi.fn>
  cancelLaunch: ReturnType<typeof vi.fn>
  relaunch: ReturnType<typeof vi.fn>
  releaseGate: ReturnType<typeof vi.fn>
  stagePrompt: ReturnType<typeof vi.fn>
  addCaller: ReturnType<typeof vi.fn>
  trackOutcome: ReturnType<typeof vi.fn>
  begin: ReturnType<typeof vi.fn>
  adoptVerdict: ReturnType<typeof vi.fn>
  openTab: ReturnType<typeof vi.fn>
  readDraft: ReturnType<typeof vi.fn>
  updateDraft: ReturnType<typeof vi.fn>
  deleteDraft: ReturnType<typeof vi.fn>
  recordLayoutApply: ReturnType<typeof vi.fn>
}

const mocks = vi.hoisted((): MockState => ({
  state: {
    unifiedTabsByWorktree: {},
    groupsByWorktree: {},
    activeWorktreeId: 'wt-1',
    activeGroupIdByWorktree: {},
    setTabCustomTitle: vi.fn(),
    setTabColor: vi.fn(),
    pinTab: vi.fn(),
    closeUnifiedTab: vi.fn()
  },
  restoreDraft: vi.fn(),
  cancelLaunch: vi.fn(),
  relaunch: vi.fn(),
  releaseGate: vi.fn(() => true),
  stagePrompt: vi.fn(() => ({ staged: true })),
  addCaller: vi.fn(() => ({})),
  trackOutcome: vi.fn(),
  begin: vi.fn(),
  adoptVerdict: vi.fn(),
  openTab: vi.fn(),
  readDraft: vi.fn(),
  updateDraft: vi.fn(),
  deleteDraft: vi.fn(),
  recordLayoutApply: vi.fn()
}))

vi.mock('@/runtime/layout-apply-send', () => ({ recordLayoutApply: mocks.recordLayoutApply }))
vi.mock('@/store', () => ({ useAppStore: { getState: () => mocks.state } }))
vi.mock('@/lib/structured-agent-session-launch', () => ({
  restoreStructuredDraftLaunch: mocks.restoreDraft,
  cancelStructuredAgentLaunch: mocks.cancelLaunch,
  relaunchFailedStructuredAgentSessionForMessage: mocks.relaunch
}))
vi.mock('@/lib/structured-agent-session-launch-registry', () => ({
  releaseStructuredLaunchCreateGate: mocks.releaseGate
}))
vi.mock('@/lib/structured-agent-session-launch-prompt', () => ({
  stageStructuredLaunchPrompt: mocks.stagePrompt
}))
vi.mock('@/lib/structured-agent-session-launch-callers', () => ({
  addStructuredLaunchCaller: mocks.addCaller
}))
vi.mock('@/lib/structured-agent-session-launch-prompt-outcome', () => ({
  trackStructuredLaunchPromptOutcome: mocks.trackOutcome
}))
vi.mock('@/lib/agent-session-launch-plan', () => ({
  adoptAgentSessionLaunchVerdict: mocks.adoptVerdict
}))
vi.mock('@/lib/structured-agent-session-launch-surface', () => ({
  openStructuredAgentSessionProvisionalTab: mocks.openTab
}))
vi.mock('@/components/native-chat/native-chat-composer-draft-store', () => ({
  structuredAgentSessionDraftScopeKey: (sessionId: string) => `agent-session:${sessionId}`,
  readNativeChatComposerDraft: mocks.readDraft,
  updateNativeChatComposerDraft: mocks.updateDraft,
  deleteNativeChatComposerDraft: mocks.deleteDraft
}))

import {
  sendStructuredDraftFirstMessage,
  switchStructuredDraftEngine
} from './structured-agent-session-draft-launch'

const draftState = (agent = 'claude') => ({
  callers: { outcome: 'pending' },
  promise: Promise.resolve({ sessionId: 's', fence: 0 }),
  intent: { agent, executionHostId: 'local', target: { kind: 'local' }, createGate: {} }
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.restoreDraft.mockReturnValue(draftState())
})

describe('the first send of a draft chat', () => {
  it('folds the text into the create as its first message, then releases the create', () => {
    const order: string[] = []
    mocks.stagePrompt.mockImplementation(() => {
      order.push('stage')
      return { staged: true }
    })
    mocks.releaseGate.mockImplementation(() => {
      order.push('release')
      return true
    })

    expect(
      sendStructuredDraftFirstMessage({
        worktreeId: 'wt-1',
        sessionId: 'session-1',
        text: 'review PR #742',
        withImages: false
      })
    ).toBe(true)

    expect(order).toEqual(['stage', 'release'])
    expect(mocks.stagePrompt.mock.calls[0]?.slice(0, 2)).toEqual(['session-1', 'review PR #742'])
    expect(mocks.releaseGate).toHaveBeenCalledWith('session-1')
  })

  it('relaunches a draft whose launch failed before the send, so the send creates the chat', () => {
    const failed = { ...draftState(), callers: { outcome: 'failed' } }
    const relaunchedPromise = Promise.resolve({ sessionId: 's', fence: 1 })
    mocks.restoreDraft.mockReturnValue(failed)
    const order: string[] = []
    mocks.relaunch.mockImplementation(() => {
      order.push('relaunch')
      failed.callers = { outcome: 'pending' }
      failed.promise = relaunchedPromise
    })
    mocks.addCaller.mockImplementation(() => {
      order.push('attach')
      return {}
    })
    mocks.releaseGate.mockImplementation(() => {
      order.push('release')
      return true
    })

    sendStructuredDraftFirstMessage({
      worktreeId: 'wt-1',
      sessionId: 'session-1',
      text: 'review PR #742',
      withImages: false
    })

    expect(mocks.relaunch).toHaveBeenCalledWith('wt-1', 'session-1')
    expect(order).toEqual(['relaunch', 'attach', 'release'])
    expect(mocks.addCaller).toHaveBeenCalledWith(
      expect.objectContaining({ launchResult: relaunchedPromise, group: { outcome: 'pending' } })
    )
  })

  it('releases the create but keeps images in the composer, which cannot ride the create', () => {
    expect(
      sendStructuredDraftFirstMessage({
        worktreeId: 'wt-1',
        sessionId: 'session-1',
        text: 'look at this',
        withImages: true
      })
    ).toBe(false)

    expect(mocks.stagePrompt).not.toHaveBeenCalled()
    expect(mocks.releaseGate).toHaveBeenCalledWith('session-1')
  })

  it('takes nothing from a chat that is not a draft', () => {
    mocks.restoreDraft.mockReturnValue(undefined)

    expect(
      sendStructuredDraftFirstMessage({
        worktreeId: 'wt-1',
        sessionId: 'session-1',
        text: 'hello',
        withImages: false
      })
    ).toBe(false)
    expect(mocks.releaseGate).not.toHaveBeenCalled()
  })
})

describe('switching the engine of an unsent draft chat', () => {
  const OLD_TAB = {
    id: 'structured-agent-session-session-1',
    contentType: 'agent-session',
    entityId: 'session-1',
    groupId: 'group-1',
    customLabel: null,
    color: null
  }

  beforeEach(() => {
    mocks.state.unifiedTabsByWorktree = { 'wt-1': [OLD_TAB] }
    mocks.state.groupsByWorktree = { 'wt-1': [{ id: 'group-1', activeTabId: OLD_TAB.id }] }
    mocks.state.activeGroupIdByWorktree = { 'wt-1': 'group-1' }
    mocks.readDraft.mockReturnValue({ text: 'half a thought', images: [] })
    mocks.begin.mockReturnValue({ sessionId: 'session-2', executionHostId: 'local' })
    mocks.adoptVerdict.mockReturnValue({ begin: mocks.begin })
    mocks.openTab.mockReturnValue({ id: 'structured-agent-session-session-2' })
  })

  it('abandons the old launch, opens a draft for the new engine in its place and closes the old tab', () => {
    expect(
      switchStructuredDraftEngine({ worktreeId: 'wt-1', sessionId: 'session-1', engine: 'codex' })
    ).toEqual({ sessionId: 'session-2' })

    expect(mocks.cancelLaunch).toHaveBeenCalledWith('wt-1', 'session-1')
    expect(mocks.adoptVerdict).toHaveBeenCalledWith(
      expect.objectContaining({
        route: 'structured-native-chat',
        requestedSurface: 'chat',
        draft: true,
        agent: 'codex',
        worktreeId: 'wt-1',
        executionHostId: 'local'
      })
    )
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session-2',
        agent: 'codex',
        targetGroupId: 'group-1',
        afterTabId: OLD_TAB.id,
        activate: true
      })
    )
    expect(mocks.state.closeUnifiedTab).toHaveBeenCalledWith(OLD_TAB.id, {
      recordInteraction: false
    })
  })

  it('opens the new tab before closing the old one, so the workspace never empties', () => {
    const order: string[] = []
    mocks.openTab.mockImplementation(() => {
      order.push('open')
      return { id: 'structured-agent-session-session-2' }
    })
    mocks.state.closeUnifiedTab.mockImplementation(() => {
      order.push('close')
    })

    switchStructuredDraftEngine({ worktreeId: 'wt-1', sessionId: 'session-1', engine: 'codex' })

    expect(order).toEqual(['open', 'close'])
  })

  it('keeps what was typed, under the new chat', () => {
    switchStructuredDraftEngine({ worktreeId: 'wt-1', sessionId: 'session-1', engine: 'codex' })

    expect(mocks.updateDraft).toHaveBeenCalledWith(
      'agent-session:session-2',
      expect.objectContaining({ text: 'half a thought' }),
      'immediate'
    )
    expect(mocks.deleteDraft).toHaveBeenCalledWith('agent-session:session-1')
  })

  it('creates nothing on the host for either engine', () => {
    switchStructuredDraftEngine({ worktreeId: 'wt-1', sessionId: 'session-1', engine: 'codex' })

    expect(mocks.releaseGate).not.toHaveBeenCalled()
    expect(mocks.stagePrompt).not.toHaveBeenCalled()
  })

  it('carries the custom title, colour and pin to the replacement tab by its tab id', () => {
    mocks.state.unifiedTabsByWorktree = {
      'wt-1': [{ ...OLD_TAB, customLabel: 'Review chat', color: '#ff0000', isPinned: true }]
    }

    switchStructuredDraftEngine({ worktreeId: 'wt-1', sessionId: 'session-1', engine: 'codex' })

    const replacementTabId = 'structured-agent-session-session-2'
    expect(mocks.state.setTabCustomTitle).toHaveBeenCalledWith(replacementTabId, 'Review chat', {
      recordInteraction: false
    })
    expect(mocks.state.setTabColor).toHaveBeenCalledWith(replacementTabId, '#ff0000', {
      recordInteraction: false
    })
    expect(mocks.state.pinTab).toHaveBeenCalledWith(replacementTabId, {
      recordInteraction: false
    })
    // main draws the tab bar, so a pin it never hears of is undone by its next frame
    expect(mocks.recordLayoutApply).toHaveBeenCalledWith(
      expect.anything(),
      'wt-1',
      expect.objectContaining({ type: 'setTabProps', tabId: replacementTabId, isPinned: true })
    )
  })

  it('leaves a background tab in the background', () => {
    mocks.state.activeGroupIdByWorktree = { 'wt-1': 'group-2' }

    switchStructuredDraftEngine({ worktreeId: 'wt-1', sessionId: 'session-1', engine: 'codex' })

    expect(mocks.openTab).toHaveBeenCalledWith(expect.objectContaining({ activate: false }))
  })

  it('does nothing for the engine it is already on, for a sent chat, or for an unknown engine', () => {
    expect(
      switchStructuredDraftEngine({ worktreeId: 'wt-1', sessionId: 'session-1', engine: 'claude' })
    ).toBeNull()
    mocks.restoreDraft.mockReturnValue(undefined)
    expect(
      switchStructuredDraftEngine({ worktreeId: 'wt-1', sessionId: 'session-1', engine: 'codex' })
    ).toBeNull()
    mocks.restoreDraft.mockReturnValue(draftState())
    expect(
      switchStructuredDraftEngine({
        worktreeId: 'wt-1',
        sessionId: 'session-1',
        engine: 'not-a-known-agent'
      })
    ).toBeNull()
    expect(mocks.cancelLaunch).not.toHaveBeenCalled()
    expect(mocks.state.closeUnifiedTab).not.toHaveBeenCalled()
  })
})
