import React, { type ComponentProps, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { vi, type Mock } from 'vitest'
import type { DashboardAgentRow } from '@/components/dashboard/useDashboardData'
import type * as HoverCardModule from '@/components/ui/hover-card'
import type { PRInfo } from '../../../../shared/github/pull-request-types'
import type { GitConflictOperation } from '../../../../shared/git-status-types'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { HostedReviewInfo } from '../../../../shared/hosted-review'
import type { Repo } from '../../../../shared/repo-types'
import type { WorktreeCardProperty } from '../../../../shared/ui-chrome-types'
import type { WorkspacePortScanResult } from '../../../../shared/workspace-ports'
import type { Worktree } from '../../../../shared/worktree/types'
import type * as WorkspaceDeleteQuickAction from './workspace-delete-quick-action'
import type { WorktreeCardProps } from './worktree-card-model'
import WorktreeCard from './WorktreeCard'

type CardStore = {
  worktreeCardProperties: WorktreeCardProperty[]
  settings: Partial<GlobalSettings> | null
  hostedReviewCache: Record<string, unknown>
  prCache: Record<string, unknown>
  issueCache: Record<string, unknown>
  repos: unknown[]
  projectGroups: unknown[]
  workspacePortScan: { key: string; result: WorkspacePortScanResult } | null
  agentActivityDisplayMode: 'compact' | 'full' | undefined
  tabsByWorktree: Record<string, { id: string }[]>
  ptyIdsByTabId: Record<string, string[]>
  gitConflictOperationByWorktree: Record<string, GitConflictOperation>
  deleteStateByWorktreeId: Record<string, { isDeleting: boolean; error: string | null }>
  sshConnectionStates: Map<string, { status: string }>
  sshTargetLabels: Map<string, string>
  removedSshTargetLabels: Map<string, string>
  sshStateByEnvironment: Map<string, unknown>
  runtimeEnvironments: { id: string; name: string }[]
  runtimeStatusByEnvironmentId: Map<string, { status?: unknown }>
  worktreesByRepo: Record<string, Worktree[]>
}

type CardActionName =
  | 'openModal'
  | 'setRenamingWorktreeId'
  | 'updateWorktreeMeta'
  | 'fetchHostedReviewForBranch'
  | 'activateWorktreeFromSidebar'
  | 'usePromptCacheCountdownStartedAt'

type CardView = {
  activityStatus: string
  sleeping: boolean
  deleteModifierPressed: boolean
  inlineHoverCard: boolean
  hideTooltipContent: boolean
  agentRows: DashboardAgentRow[]
  hoverOpenChangeByRoot: Map<HTMLElement, (open: boolean) => void>
}

const hoisted = vi.hoisted((): { actions: Record<CardActionName, Mock>; view: CardView } => ({
  actions: {
    openModal: vi.fn(),
    setRenamingWorktreeId: vi.fn(),
    updateWorktreeMeta: vi.fn(),
    fetchHostedReviewForBranch: vi.fn(),
    activateWorktreeFromSidebar: vi.fn(),
    usePromptCacheCountdownStartedAt: vi.fn()
  },
  view: {
    activityStatus: 'idle',
    sleeping: false,
    deleteModifierPressed: false,
    inlineHoverCard: false,
    hideTooltipContent: false,
    agentRows: [],
    hoverOpenChangeByRoot: new Map()
  }
}))

export const cardActions = hoisted.actions
export const cardView = hoisted.view

function initialStore(): CardStore {
  return {
    worktreeCardProperties: ['status'],
    settings: null,
    hostedReviewCache: {},
    prCache: {},
    issueCache: {},
    repos: [],
    projectGroups: [],
    workspacePortScan: null,
    agentActivityDisplayMode: undefined,
    tabsByWorktree: {},
    ptyIdsByTabId: {},
    gitConflictOperationByWorktree: {},
    deleteStateByWorktreeId: {},
    sshConnectionStates: new Map(),
    sshTargetLabels: new Map(),
    removedSshTargetLabels: new Map(),
    sshStateByEnvironment: new Map(),
    runtimeEnvironments: [],
    runtimeStatusByEnvironmentId: new Map(),
    worktreesByRepo: {}
  }
}

export const cardStore = initialStore()

export function resetCardFixture(): void {
  vi.clearAllMocks()
  cardActions.usePromptCacheCountdownStartedAt.mockReset().mockReturnValue(null)
  Object.assign(cardStore, initialStore())
  Object.assign(cardView, {
    activityStatus: 'idle',
    sleeping: false,
    deleteModifierPressed: false,
    inlineHoverCard: false,
    hideTooltipContent: false,
    agentRows: []
  })
  cardView.hoverOpenChangeByRoot.clear()
}

vi.mock('@/store', () => {
  const getState = () => ({
    ...cardStore,
    ...cardActions,
    browserTabsByWorktree: {},
    createBrowserTab: vi.fn(),
    deleteFolderWorkspace: vi.fn(),
    fetchIssue: vi.fn(),
    fetchLinearIssue: vi.fn(),
    linearIssueCache: {},
    openTaskPage: vi.fn(),
    recordFeatureInteraction: vi.fn(),
    remoteBranchConflictByWorktreeId: {},
    renamingWorktreeId: null,
    replaceWorkspacePortScans: vi.fn(),
    setActiveWorktree: vi.fn(),
    setRemoteBrowserPageHandle: vi.fn(),
    setWorkspacePortScanRefreshing: vi.fn(),
    sshTargetsHydrated: true
  })
  return {
    useAppStore: Object.assign((selector: (state: unknown) => unknown) => selector(getState()), {
      getState,
      subscribe: () => () => {}
    })
  }
})

vi.mock('@/components/ui/hover-card', async (importOriginal) => {
  const real = await importOriginal<typeof HoverCardModule>()
  return {
    ...real,
    HoverCard: (props: ComponentProps<typeof real.HoverCard>) =>
      cardView.inlineHoverCard ? (
        <div
          data-hovercard-root=""
          data-open={String(Boolean(props.open))}
          data-hover-open-delay={props.openDelay}
          ref={(el) => {
            if (el && props.onOpenChange) {
              cardView.hoverOpenChangeByRoot.set(el, props.onOpenChange)
            }
          }}
        >
          {props.children}
        </div>
      ) : (
        <real.HoverCard {...props} />
      ),
    HoverCardContent: (props: ComponentProps<typeof real.HoverCardContent>) =>
      cardView.inlineHoverCard ? (
        <div data-hover-card-content="">{props.children}</div>
      ) : (
        <real.HoverCardContent {...props} />
      ),
    HoverCardTrigger: (props: ComponentProps<typeof real.HoverCardTrigger>) => {
      if (!cardView.inlineHoverCard) {
        return <real.HoverCardTrigger {...props} />
      }
      return React.isValidElement<Record<string, unknown>>(props.children) ? (
        React.cloneElement(props.children, { 'data-hover-card-trigger': '' })
      ) : (
        <>{props.children}</>
      )
    }
  }
})

vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: ReactNode }) =>
    cardView.hideTooltipContent ? null : <>{children}</>,
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>
}))

vi.mock('@/lib/worktree-activation', () => ({ activateAndRevealWorktree: vi.fn() }))

vi.mock('@/lib/sidebar-worktree-activation', () => ({
  activateWorktreeFromSidebar: hoisted.actions.activateWorktreeFromSidebar
}))

vi.mock('./use-worktree-activity-status', () => ({
  useWorktreeActivityStatus: () => cardView.activityStatus
}))

vi.mock('./use-worktree-sleep-state', () => ({
  useIsSleepingWorktree: () => cardView.sleeping
}))

vi.mock('./CacheTimer', () => ({
  default: () => null,
  usePromptCacheCountdownStartedAt: hoisted.actions.usePromptCacheCountdownStartedAt
}))

vi.mock('./useWorktreeAgentRows', () => ({ useWorktreeAgentRows: () => cardView.agentRows }))

vi.mock('./WorktreeCardAgents', () => ({
  default: ({ className, agents }: { className?: string; agents?: DashboardAgentRow[] }) => (
    <div className={className} data-agent-count={agents?.length ?? ''} data-worktree-agents="" />
  )
}))

vi.mock('./WorktreeContextMenu', () => ({
  default: ({ children }: { children: ReactNode }) => (
    <div data-testid="context-menu-wrapper">{children}</div>
  ),
  WORKTREE_CONTEXT_MENU_SCOPE_ATTR: 'data-quirky-context-menu-scope',
  WORKTREE_NATIVE_CONTEXT_MENU_ATTR: 'data-worktree-native-context-menu'
}))

vi.mock('./workspace-delete-quick-action', async (importOriginal) => ({
  ...(await importOriginal<typeof WorkspaceDeleteQuickAction>()),
  useWorkspaceDeleteModifierPressed: () => cardView.deleteModifierPressed
}))

export const COMPACT_NEW_CARDS = {
  compactWorktreeCards: true,
  experimentalNewWorktreeCardStyle: true
}
export const DETAILED_NEW_CARDS = {
  compactWorktreeCards: false,
  experimentalNewWorktreeCardStyle: true
}
export const DETAILED_LEGACY_CARDS = {
  compactWorktreeCards: false,
  experimentalNewWorktreeCardStyle: false
}

export function makeRepo(overrides: Partial<Repo> = {}): Repo {
  return {
    id: 'repo-1',
    path: '/repo',
    displayName: 'quirky',
    badgeColor: '#999999',
    addedAt: 1,
    ...overrides
  }
}

export function makeWorktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    id: 'repo-1::/repo/worktrees/pr-456',
    repoId: 'repo-1',
    path: '/repo/worktrees/pr-456',
    displayName: 'Fix stale GH PR',
    branch: 'feature/local-branch',
    head: 'abc123',
    isBare: false,
    isMainWorktree: false,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    ...overrides
  }
}

export function makeHostedReview(overrides: Partial<HostedReviewInfo> = {}): HostedReviewInfo {
  return {
    provider: 'github',
    number: 456,
    title: 'Fix stale GH PR',
    state: 'open',
    url: 'https://github.com/acme/quirky/pull/456',
    status: 'success',
    updatedAt: '2026-05-17T00:00:00.000Z',
    mergeable: 'MERGEABLE',
    ...overrides
  }
}

export function makePRInfo(overrides: Partial<PRInfo> = {}): PRInfo {
  return {
    number: 456,
    title: 'Fix stale GH PR',
    state: 'open',
    url: 'https://github.com/acme/quirky/pull/456',
    checksStatus: 'success',
    updatedAt: '2026-05-17T00:00:00.000Z',
    mergeable: 'MERGEABLE',
    ...overrides
  }
}

export function makePortScan(worktree: Worktree): { key: string; result: WorkspacePortScanResult } {
  return {
    key: 'repo-1',
    result: {
      platform: 'darwin',
      scannedAt: 1,
      ports: [
        {
          id: '127.0.0.1:58941:1234',
          bindHost: '127.0.0.1',
          connectHost: '127.0.0.1',
          port: 58941,
          pid: 1234,
          processName: 'node',
          protocol: 'http',
          kind: 'workspace',
          owner: {
            worktreeId: worktree.id,
            repoId: worktree.repoId,
            displayName: worktree.displayName,
            path: worktree.path,
            confidence: 'cwd'
          }
        }
      ]
    }
  }
}

export function cacheHostedReview(
  data: HostedReviewInfo | null,
  entry: {
    fetchedAt?: number
    linkedReviewHintKey?: string
    branchLookupGitHubPRNumber?: number
  } = {},
  key = 'local::repo-1::feature/local-branch'
): void {
  cardStore.hostedReviewCache[key] = { data, fetchedAt: Date.now(), ...entry }
}

export function cacheBranchPR(
  data: PRInfo | null,
  fetchedAt = Date.now(),
  key = 'repo-1::feature/local-branch'
): void {
  cardStore.prCache[key] = { data, fetchedAt }
}

export function cardElement(
  worktree: Partial<Worktree> = {},
  props: Partial<WorktreeCardProps> = {}
): React.JSX.Element {
  return (
    <WorktreeCard worktree={makeWorktree(worktree)} repo={makeRepo()} isActive={false} {...props} />
  )
}

export function renderCard(
  worktree: Partial<Worktree> = {},
  props: Partial<WorktreeCardProps> = {}
): string {
  return renderToStaticMarkup(cardElement(worktree, props))
}
