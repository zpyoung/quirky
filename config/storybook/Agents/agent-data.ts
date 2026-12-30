import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { AgentPaneThread } from '@/components/activity/activity-thread-types'
import type {
  ResumeCandidate,
  ResumeFailure
} from '@/components/native-chat-resume-on-restart-grouping'
import type { AgentSessionContinuationRequest } from '@/lib/agent-session-continuation'
import type { AgentSessionModelCatalogResult } from '../../../src/shared/agent-session-wire'
import type { Repo } from '../../../src/shared/repo-types'
import type { Worktree } from '../../../src/shared/worktree/types'
import type { TerminalTab } from '../../../src/shared/terminal-tab-types'
import type { RuntimeRpcSuccess } from '../../../src/shared/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../src/shared/runtime-types'
import { getDefaultSettings } from '../../../src/shared/constants'
import { makePaneKey } from '../../../src/shared/stable-pane-id'

const recordedAt = Date.UTC(2026, 11, 28, 16)
export const agentRepo = {
  id: 'story-agent-repo',
  path: '/work/atlas',
  displayName: 'Atlas',
  badgeColor: '#8b5cf6',
  addedAt: recordedAt,
  kind: 'git',
  executionHostId: 'local'
} satisfies Repo

export const agentWorkspace = {
  id: `${agentRepo.id}::/work/atlas/accessibility`,
  repoId: agentRepo.id,
  path: '/work/atlas/accessibility',
  head: '9ba5101',
  branch: 'feature/keyboard-navigation',
  isBare: false,
  isMainWorktree: false,
  displayName: 'Keyboard navigation',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: true,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: recordedAt
} satisfies Worktree

export const launchCatalog = {
  origin: 'probe',
  fetchedAt: recordedAt,
  models: [
    { id: 'atlas-balanced', label: 'Atlas Balanced', isDefault: true, efforts: [] },
    {
      id: 'atlas-deep',
      label: 'Atlas Deep',
      isDefault: false,
      efforts: [
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High' }
      ]
    }
  ]
} satisfies AgentSessionModelCatalogResult

export const restartCandidates = [
  {
    sessionId: 'agent-story-codex',
    workspaceId: agentWorkspace.id,
    agent: 'codex',
    trigger: 'quit',
    latestPrompt: 'Repair the keyboard focus order',
    recordedAt,
    model: 'Atlas Deep'
  },
  {
    sessionId: 'agent-story-claude',
    workspaceId: agentWorkspace.id,
    agent: 'claude',
    trigger: 'quit',
    latestPrompt: 'Review the accessibility checklist',
    recordedAt,
    model: 'Claude Sonnet'
  }
] satisfies [ResumeCandidate, ResumeCandidate]

export const restartFailure = {
  ...restartCandidates[0],
  failedAt: recordedAt + 5_000,
  outcome: 'refused',
  reason: 'agent_session_not_attached',
  retryable: true
} satisfies ResumeFailure

export const continuationRequest = {
  worktreeId: agentWorkspace.id,
  workspacePath: agentWorkspace.path,
  initialCwd: `${agentWorkspace.path}/packages/renderer`,
  launchSource: 'terminal_context_menu',
  source: {
    sourceAgent: 'claude',
    sourceTitle: 'Keyboard focus audit',
    capturedText:
      'Checked toolbar navigation. The settings popover still needs an Escape regression case.',
    lastPrompt: 'Audit the keyboard focus order and document any gaps.',
    lastAssistantMessage:
      'The toolbar is fixed; the settings popover still needs an Escape regression case.'
  }
} satisfies AgentSessionContinuationRequest

export function activityThreads(): AgentPaneThread[] {
  return [
    activityThread(
      'Repair keyboard focus order',
      'working',
      'codex',
      true,
      'Tracing focus when a settings popover closes.'
    ),
    activityThread(
      'Review accessibility checklist',
      'waiting',
      'claude',
      true,
      'The draft checklist is ready for review.'
    ),
    activityThread(
      'Document keyboard shortcuts',
      'done',
      'codex',
      false,
      'Updated the keyboard shortcut reference.'
    )
  ]
}

function activityThread(
  title: string,
  state: 'working' | 'waiting' | 'done',
  agent: 'codex' | 'claude',
  unread: boolean,
  responsePreview: string
): AgentPaneThread {
  const tab: TerminalTab = {
    id: `story-${state}`,
    worktreeId: agentWorkspace.id,
    ptyId: null,
    title,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: recordedAt,
    launchAgent: agent
  }
  const paneKey = makePaneKey(tab.id, '11111111-1111-4111-8111-111111111111')
  const entry = {
    paneKey,
    state,
    prompt: title,
    stateHistory: [],
    agentType: agent,
    updatedAt: recordedAt,
    stateStartedAt: recordedAt
  }
  const event = {
    id: paneKey,
    state,
    timestamp: recordedAt,
    observedAt: recordedAt,
    worktree: agentWorkspace,
    repo: agentRepo,
    entry,
    tab,
    agentType: agent,
    agentAlive: state !== 'done',
    unread
  }
  return {
    paneKey,
    paneTitle: title,
    worktree: agentWorkspace,
    repo: agentRepo,
    tab,
    agentType: agent,
    currentAgentState: state === 'done' ? null : state,
    currentAgentEntry: state === 'done' ? null : entry,
    paneEntry: entry,
    responsePreview,
    latestTimestamp: recordedAt,
    latestEvent: event,
    events: [event],
    unread
  }
}

export function useAgentFixture<State>(state: State, setup: (state: State) => () => void): boolean {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let active = true
    let restore: (() => void) | undefined
    // A replacement story installs its fixture after the previous story has restored its own.
    queueMicrotask(() => {
      if (active) {
        restore = setup(state)
        setReady(true)
      }
    })
    return () => {
      active = false
      // Child components still need the fixture during their passive unmount effects.
      if (restore) {
        queueMicrotask(restore)
      }
    }
  }, [setup, state])
  return ready
}

export function seedAgentStore<T extends keyof AppState>(patch: Pick<AppState, T>): () => void {
  const previous = useAppStore.getState()
  const restore = { ...patch }
  for (const key in restore) {
    restore[key] = previous[key]
  }
  useAppStore.setState(patch)
  return () => useAppStore.setState(restore)
}

export function rpcSuccess(result: unknown): RuntimeRpcSuccess<unknown> {
  return {
    id: 'agent-story-response',
    ok: true,
    result,
    _meta: { runtimeId: 'agent-story-runtime' }
  }
}

export const sampleRuntimeStatus: RuntimeStatus = {
  runtimeId: 'agent-story-runtime',
  rendererGraphEpoch: 1,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  capabilities: []
}

export function seedAgentSettings(
  overrides: Partial<NonNullable<AppState['settings']>> = {}
): () => void {
  let settings = { ...getDefaultSettings('/home/storybook'), ...overrides }
  return seedAgentStore({
    settings,
    updateSettings: async (updates) => {
      settings = { ...settings, ...updates }
      useAppStore.setState({ settings })
    }
  })
}

type AgentBridge = {
  runtime?: Partial<Window['api']['runtime']>
  ui?: Partial<Window['api']['ui']>
}

export function seedAgentBridge(bridge: AgentBridge): () => void {
  const previous = Object.getOwnPropertyDescriptor(window, 'api')
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ...window.api,
      ...(bridge.runtime ? { runtime: { ...window.api?.runtime, ...bridge.runtime } } : {}),
      ...(bridge.ui ? { ui: { ...window.api?.ui, ...bridge.ui } } : {})
    }
  })
  return () => {
    if (previous) {
      Object.defineProperty(window, 'api', previous)
    } else {
      Reflect.deleteProperty(window, 'api')
    }
  }
}
