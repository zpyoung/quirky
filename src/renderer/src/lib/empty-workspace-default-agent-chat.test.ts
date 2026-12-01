import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../shared/global-settings-types'
import { getDefaultSettings } from '../../../shared/constants'
import { useAppStore } from '@/store'
import {
  emptyWorkspaceDefaultChatAwaitsDetection,
  loadEmptyWorkspaceDefaultChatDetection,
  openDefaultAgentChatInEmptyWorkspace
} from './empty-workspace-default-agent-chat'

const mocks = vi.hoisted(() => ({
  openChatTab: vi.fn(),
  runnableEngines: vi.fn<() => string[]>(),
  detectionTargetKey: vi.fn<() => string | undefined>(),
  seedShell: vi.fn(() => true)
}))

vi.mock('@/lib/launch-chat-in-new-tab', () => ({ openChatTab: mocks.openChatTab }))
vi.mock('@/lib/runnable-chat-engines', () => ({
  listRunnableChatEngines: mocks.runnableEngines
}))
vi.mock('@/hooks/useAgentDetectionTarget', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAgentDetectionTargetKeyForWorktree: mocks.detectionTargetKey
}))

const initialAppStoreState = useAppStore.getState()

function seedSettings(settings: Partial<GlobalSettings>): void {
  useAppStore.setState({
    detectedAgentIds: ['claude', 'codex'],
    settings: {
      ...getDefaultSettings('/tmp'),
      defaultAgentOpensChat: true,
      newChatEngine: { agent: 'codex' },
      disabledTuiAgents: [],
      ...settings
    }
  })
}

function opened(tabId: string | null, settlement?: Promise<{ kind: string }>) {
  return {
    kind: 'opened',
    tabId,
    launch: {
      surface: tabId ? { kind: 'local-chat', tabId } : { kind: 'host-published' },
      ...(settlement ? { structuredSettlement: settlement } : {})
    }
  }
}

beforeEach(() => {
  mocks.detectionTargetKey.mockReturnValue('local')
  mocks.runnableEngines.mockReturnValue(['claude', 'codex'])
  mocks.openChatTab.mockReturnValue(opened(null))
})

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
  useAppStore.setState(initialAppStoreState, true)
})

describe('openDefaultAgentChatInEmptyWorkspace', () => {
  it('opens a chat on the engine New chats start on', () => {
    seedSettings({})

    // The chat's tab opens once its host admits it, so none is primary yet.
    expect(openDefaultAgentChatInEmptyWorkspace('wt-1', mocks.seedShell)).toEqual({
      primaryTabId: null
    })
    expect(mocks.openChatTab).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreeId: 'wt-1',
        launchSource: 'unknown',
        pendingActivationSpawn: true
      }),
      { engine: 'codex' }
    )
  })

  it('makes the chat tab primary when it opened at once', () => {
    seedSettings({})
    mocks.openChatTab.mockReturnValue(opened('chat-tab'))

    expect(openDefaultAgentChatInEmptyWorkspace('wt-1', mocks.seedShell)).toEqual({
      primaryTabId: 'chat-tab'
    })
  })

  // The function's promise: no agent nobody asked for. A chat that fails to start gets the shell.
  it('seeds a plain shell when the chat fails to start', async () => {
    seedSettings({})
    mocks.openChatTab.mockReturnValue(opened(null, Promise.resolve({ kind: 'failed' })))

    openDefaultAgentChatInEmptyWorkspace('wt-1', mocks.seedShell)

    await vi.waitFor(() => expect(mocks.seedShell).toHaveBeenCalledOnce())
  })

  it('seeds nothing when the chat starts', async () => {
    seedSettings({})
    mocks.openChatTab.mockReturnValue(opened(null, Promise.resolve({ kind: 'structured' })))

    openDefaultAgentChatInEmptyWorkspace('wt-1', mocks.seedShell)
    await Promise.resolve()

    expect(mocks.seedShell).not.toHaveBeenCalled()
  })

  it('leaves the shell to the caller when the chat is refused', () => {
    seedSettings({})
    mocks.openChatTab.mockReturnValue({ kind: 'refused', reason: 'remote-execution-host' })

    expect(openDefaultAgentChatInEmptyWorkspace('wt-1', mocks.seedShell)).toBeNull()
  })

  it('does nothing unless Chat is the default agent', () => {
    seedSettings({ defaultAgentOpensChat: false })

    expect(openDefaultAgentChatInEmptyWorkspace('wt-1', mocks.seedShell)).toBeNull()
    expect(mocks.openChatTab).not.toHaveBeenCalled()
  })

  it('opens Chat even when the stored default agent is Blank Terminal', () => {
    seedSettings({ defaultTuiAgent: 'blank' })

    expect(openDefaultAgentChatInEmptyWorkspace('wt-1', mocks.seedShell)).not.toBeNull()
    expect(mocks.openChatTab).toHaveBeenCalledOnce()
  })

  it('opens a chat with no engine when none is installed, so its composer can say so', () => {
    seedSettings({})
    mocks.runnableEngines.mockReturnValue([])

    openDefaultAgentChatInEmptyWorkspace('wt-1', mocks.seedShell)

    expect(mocks.openChatTab).toHaveBeenCalledWith(expect.anything(), { engine: null })
  })

  it('reads the agents detected on the workspace SSH host', () => {
    seedSettings({})
    mocks.detectionTargetKey.mockReturnValue('ssh:conn-1')
    useAppStore.setState({ remoteDetectedAgentIds: { 'conn-1': ['claude'] } })

    expect(openDefaultAgentChatInEmptyWorkspace('wt-1', mocks.seedShell)).not.toBeNull()
  })

  it('waits for the host list rather than opening a chat on a guess', () => {
    seedSettings({})
    mocks.detectionTargetKey.mockReturnValue('ssh:conn-1')
    useAppStore.setState({ remoteDetectedAgentIds: {} })

    expect(openDefaultAgentChatInEmptyWorkspace('wt-1', mocks.seedShell)).toBeNull()
    expect(mocks.openChatTab).not.toHaveBeenCalled()
  })

  it('treats a workspace whose host is unresolved as unknown', () => {
    seedSettings({})
    mocks.detectionTargetKey.mockReturnValue(undefined)

    expect(emptyWorkspaceDefaultChatAwaitsDetection('wt-1')).toBe(false)
    expect(openDefaultAgentChatInEmptyWorkspace('wt-1', mocks.seedShell)).toBeNull()
    expect(mocks.openChatTab).not.toHaveBeenCalled()
  })
})

describe('agent detection for the default chat', () => {
  it('waits only while Chat is the default agent and the host list has not loaded', () => {
    seedSettings({})
    mocks.detectionTargetKey.mockReturnValue('ssh:conn-1')
    useAppStore.setState({ remoteDetectedAgentIds: {} })
    expect(emptyWorkspaceDefaultChatAwaitsDetection('wt-1')).toBe(true)

    useAppStore.setState({ remoteDetectedAgentIds: { 'conn-1': [] } })
    expect(emptyWorkspaceDefaultChatAwaitsDetection('wt-1')).toBe(false)

    seedSettings({ defaultAgentOpensChat: false })
    useAppStore.setState({ remoteDetectedAgentIds: {} })
    expect(emptyWorkspaceDefaultChatAwaitsDetection('wt-1')).toBe(false)
  })

  it('probes the workspace host and gives up after a bounded wait', async () => {
    vi.useFakeTimers()
    seedSettings({})
    mocks.detectionTargetKey.mockReturnValue('ssh:conn-1')
    const ensureRemoteDetectedAgents = vi.fn(() => new Promise<never>(() => {}))
    useAppStore.setState({ ensureRemoteDetectedAgents })
    let settled = false

    void loadEmptyWorkspaceDefaultChatDetection('wt-1').then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)

    expect(ensureRemoteDetectedAgents).toHaveBeenCalledWith('conn-1')
    expect(settled).toBe(true)
  })
})
