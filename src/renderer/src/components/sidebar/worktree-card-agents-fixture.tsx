import type { ReactNode } from 'react'
import { vi, type Mock } from 'vitest'
import type { DashboardAgentRow as DashboardAgentRowData } from '@/components/dashboard/useDashboardData'

type MockAgentOptions = {
  paneKey?: string
  tabId?: string
  agentType?: string
  rowSource?: DashboardAgentRowData['rowSource']
  state?: string
  startedAt?: number
  prompt?: string
  lastAssistantMessage?: string
  stateStartedAt?: number
  terminalHandle?: string
  worktreeId?: string
  orchestration?: {
    parentPaneKey?: string
    parentTerminalHandle?: string
    coordinatorHandle?: string
  }
  lineage?: {
    depth: number
    isFirstSibling: boolean
    isLastSibling: boolean
    childCount: number
  }
}

export function mockAgent({
  paneKey = 'tab-1:1',
  tabId = paneKey.split(':')[0],
  agentType,
  rowSource,
  state = 'working',
  startedAt,
  prompt,
  lastAssistantMessage,
  stateStartedAt = 1000,
  terminalHandle,
  worktreeId,
  orchestration,
  lineage
}: MockAgentOptions = {}): DashboardAgentRowData {
  // SAFETY: a partial row holding only the fields the agent list reads.
  return {
    paneKey,
    tab: { id: tabId },
    agentType,
    rowSource,
    state,
    startedAt,
    entry: {
      paneKey,
      worktreeId,
      prompt,
      lastAssistantMessage,
      state,
      stateStartedAt,
      updatedAt: stateStartedAt,
      stateHistory: prompt === undefined ? undefined : [],
      terminalHandle,
      orchestration
    },
    lineage
  } as unknown as DashboardAgentRowData
}

type RowActivation = {
  paneKey: string
  onActivate: (tabId: string, paneKey: string) => void
}

type AgentView = {
  agents: DashboardAgentRowData[]
  now: number
  focusedPaneKey: string | null
  rowActivations: RowActivation[]
}

type AgentFixtureState = {
  store: Record<string, unknown>
  view: AgentView
  activation: Record<'activateAndRevealWorktree' | 'activateTabAndFocusPane', Mock>
  sendPromptToSidebarAgentTarget: Mock
}

const hoisted = vi.hoisted((): AgentFixtureState => ({
  store: {},
  view: { agents: [], now: 2000, focusedPaneKey: null, rowActivations: [] },
  activation: {
    activateAndRevealWorktree: vi.fn(),
    activateTabAndFocusPane: vi.fn()
  },
  sendPromptToSidebarAgentTarget: vi.fn()
}))

export const agentStore = hoisted.store
export const agentView = hoisted.view
export const activationMocks = hoisted.activation

export function resetAgentFixture(): void {
  vi.clearAllMocks()
  activationMocks.activateAndRevealWorktree.mockReset()
  activationMocks.activateTabAndFocusPane.mockReset()
  for (const key of Object.keys(agentStore)) {
    delete agentStore[key]
  }
  Object.assign(agentStore, {
    agentActivityDisplayMode: undefined,
    acknowledgedAgentsByPaneKey: {},
    retainedAgentsByPaneKey: {},
    cacheTimerByKey: {},
    dropAgentStatus: vi.fn(),
    dismissRetainedAgent: vi.fn(),
    acknowledgeAgents: vi.fn(),
    agentSendPopoverTargetMode: null,
    agentStatusByPaneKey: {},
    agentStatusEpoch: 0,
    tabsByWorktree: {},
    unifiedTabsByWorktree: {},
    terminalLayoutsByTabId: {},
    ptyIdsByTabId: {},
    runtimePaneTitlesByTabId: {},
    sendPromptToSidebarAgentTarget: hoisted.sendPromptToSidebarAgentTarget,
    settings: { promptCacheTimerEnabled: true, promptCacheTtlMs: 60_000 }
  })
  Object.assign(agentView, { agents: [], now: 2000, focusedPaneKey: null, rowActivations: [] })
}

vi.mock('@/store', () => ({
  useAppStore: Object.assign((selector: (state: unknown) => unknown) => selector(hoisted.store), {
    getState: () => hoisted.store
  })
}))

vi.mock('@/lib/worktree-activation', () => ({
  activateAndRevealWorktree: hoisted.activation.activateAndRevealWorktree
}))

vi.mock('@/lib/activate-tab-and-focus-pane', () => ({
  activateTabAndFocusPane: hoisted.activation.activateTabAndFocusPane
}))

vi.mock('./useWorktreeAgentRows', () => ({ useWorktreeAgentRows: () => hoisted.view.agents }))

vi.mock('@/hooks/use-now', () => ({ useNow: () => hoisted.view.now }))

vi.mock('./focused-agent-row-highlight', () => ({
  useFocusedAgentPaneKey: () => hoisted.view.focusedPaneKey
}))

vi.mock('@/components/ui/tooltip', () => ({
  TooltipProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>
}))

vi.mock('@/components/dashboard/DashboardAgentRow', () => ({
  default: ({
    agent,
    isFocusedPane,
    sendTargetStatus,
    sendTargetDisabledReason,
    onSendTargetClick,
    childAgentCount,
    childAgentsExpanded,
    onToggleChildAgents,
    onActivate
  }: {
    agent: { paneKey: string }
    isFocusedPane?: boolean
    sendTargetStatus?: 'eligible' | 'disabled' | 'sending'
    sendTargetDisabledReason?: string
    onSendTargetClick?: (paneKey: string) => void
    childAgentCount?: number
    childAgentsExpanded?: boolean
    onToggleChildAgents?: () => void
    onActivate: (tabId: string, paneKey: string) => void
  }) => {
    hoisted.view.rowActivations.push({ paneKey: agent.paneKey, onActivate })
    return (
      <div
        data-testid="agent-row"
        data-focused={isFocusedPane ? 'true' : 'false'}
        data-agent-send-target={sendTargetStatus}
        data-disabled-reason={sendTargetDisabledReason}
        data-has-send-handler={typeof onSendTargetClick === 'function' ? 'true' : 'false'}
        data-pane-key={agent.paneKey}
      >
        {agent.paneKey}
        {typeof childAgentCount === 'number' && childAgentCount > 0 ? (
          <button
            type="button"
            aria-label={`${childAgentsExpanded ? 'Hide' : 'Show'} ${childAgentCount} child ${
              childAgentCount === 1 ? 'agent' : 'agents'
            }`}
            aria-expanded={childAgentsExpanded ?? false}
            onClick={onToggleChildAgents}
          >
            +{childAgentCount}
          </button>
        ) : null}
      </div>
    )
  }
}))
