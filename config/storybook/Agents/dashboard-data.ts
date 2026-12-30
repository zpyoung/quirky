import {
  createElement,
  Fragment,
  useLayoutEffect,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction
} from 'react'
import { useAppStore, type AppState } from '@/store'
import {
  readLocalRuntimeCapabilitiesOrUnknown,
  setLocalRuntimeCapabilitiesForTests
} from '@/runtime/local-runtime-capabilities'
import type { RuntimeCapability } from '../../../src/shared/protocol-version'
import type { RuntimeRpcResponse } from '../../../src/shared/runtime-rpc-envelope'
import { getDefaultSettings } from '../../../src/shared/constants'
import type { DashboardCard, DashboardSnapshot } from '../../../src/shared/dashboard-snapshot'
import type { AgentStatusEntry } from '../../../src/shared/agent-status-types'
import type { Repo } from '../../../src/shared/repo-types'
import type { Worktree } from '../../../src/shared/worktree/types'
import type { TerminalTab } from '../../../src/shared/terminal-tab-types'
import type { StoryEnvironment } from '../environment'

type Api = Window['api']

export function installAppStoryState(patch: Partial<AppState>) {
  const previous = useAppStore.getState()
  const restore = (): void => {
    useAppStore.setState((state) => {
      const next = { ...state }
      for (const key of Object.keys(patch)) {
        Reflect.set(next, key, Reflect.get(previous, key))
      }
      return next
    }, true)
  }
  useAppStore.setState(patch)
  return restore
}

type ScopedApi = { [K in keyof Api]?: Partial<Api[K]> }

export function installStoryApi(methods: ScopedApi) {
  const descriptor = Object.getOwnPropertyDescriptor(window, 'api')
  const api = window.api
  const entries: [string, object][] = Object.entries(methods)
  const overrides = Object.fromEntries(
    entries.map(([key, value]) => [key, { ...Reflect.get(api ?? {}, key), ...value }])
  )
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { ...api, ...overrides }
  })
  return () => {
    if (descriptor) {
      Object.defineProperty(window, 'api', descriptor)
    } else {
      Reflect.deleteProperty(window, 'api')
    }
  }
}

export function runtimeResult(result: unknown): RuntimeRpcResponse<unknown> {
  return { id: 'storybook', ok: true, result, _meta: { runtimeId: 'storybook' } }
}

export function runtimeFailure(code: string, message: string): RuntimeRpcResponse<unknown> {
  return { id: 'storybook', ok: false, error: { code, message } }
}

export function installRuntimeStory(
  capabilities: readonly RuntimeCapability[],
  methods: Pick<Api['runtime'], 'call'> & Partial<Pick<Api['runtime'], 'subscribe'>>
) {
  const previous = readLocalRuntimeCapabilitiesOrUnknown()
  setLocalRuntimeCapabilitiesForTests(capabilities)
  const restore = installStoryApi({
    runtime: {
      ...methods,
      cancelCall: () => {}
    }
  })
  return () => {
    setLocalRuntimeCapabilitiesForTests(previous)
    restore()
  }
}

type StoryInstaller = () => () => void

function StoryFixture({
  install,
  setInstalled
}: {
  install: StoryInstaller
  setInstalled: Dispatch<SetStateAction<StoryInstaller | null>>
}): null {
  useLayoutEffect(() => {
    const restore = install()
    setInstalled(() => install)
    return restore
  }, [install, setInstalled])
  return null
}

export function ScopedStory({
  install,
  children
}: {
  install: StoryInstaller
  children: ReactNode
}): ReactNode {
  const [installed, setInstalled] = useState<StoryInstaller | null>(null)
  // Mount the fixture first; the trailing sibling tears it down after the story unmounts.
  return createElement(
    Fragment,
    null,
    installed === install ? children : null,
    createElement(StoryFixture, { install, setInstalled })
  )
}

const orchard: Repo = {
  id: 'orchard',
  path: '/storybook/orchard',
  displayName: 'Orchard',
  badgeColor: '#45a674',
  addedAt: 0
}
const harbor: Repo = {
  id: 'harbor',
  path: '/storybook/harbor',
  displayName: 'Harbor',
  badgeColor: '#4b8ad6',
  addedAt: 0
}
export const dashboardRepos = [orchard, harbor]

function card(
  repo: Repo,
  worktreeName: string,
  bucket: DashboardCard['bucket'],
  task: string,
  details: Partial<DashboardCard> = {}
): DashboardCard {
  const leafId = '11223344-1234-4123-8123-112233445566'
  return {
    paneKey: `${worktreeName}:${leafId}`,
    ptyId: null,
    agentType: 'claude',
    bucket,
    dotState: bucket === 'attention' ? 'waiting' : bucket,
    task,
    repoId: repo.id,
    worktreeId: `${repo.id}::${repo.path}/${worktreeName}`,
    tabId: worktreeName,
    leafId,
    repoName: repo.displayName,
    worktreeName,
    hostKind: 'local',
    executionHostId: 'local',
    workspaceKind: 'worktree',
    startedAt: 0,
    finishedAt: null,
    stateChangedAt: 0,
    unseen: bucket === 'attention' || bucket === 'done',
    ...details
  }
}

const reviewStatus = { id: 'review', label: 'Ready for review', color: 'purple' }
const developmentStatus = { id: 'development', label: 'In development', color: 'blue' }

const attention = card(orchard, 'invoice-migration', 'attention', 'Migrate invoice records.', {
  workspaceStatusId: reviewStatus.id,
  workspaceStatusLabel: reviewStatus.label,
  ptyId: 'storybook-invoice-preview',
  askSummary: 'Keep the old invoice IDs after migration?',
  review: { number: 42, state: 'draft' }
})
const working = card(harbor, 'checkout-speed', 'working', 'Profile the checkout index.', {
  workspaceStatusId: developmentStatus.id,
  workspaceStatusLabel: developmentStatus.label,
  agentType: 'codex',
  subagents: [{ id: 'profile', name: 'Index profiler', dotState: 'working' }]
})
const done = card(orchard, 'audit-export', 'done', 'Add an export for audit events.', {
  workspaceStatusId: reviewStatus.id,
  workspaceStatusLabel: reviewStatus.label,
  review: { number: 18, state: 'merged' }
})
const idle = card(harbor, 'docs-refresh', 'idle', 'Review the upgrade guide.')

export function dashboardSnapshot(
  environment: Pick<StoryEnvironment, 'connection' | 'content' | 'data'>,
  showIdle = false
): DashboardSnapshot {
  let cards = [attention, working, done, idle]
  if (environment.data === 'empty' || environment.data === 'error') {
    cards = []
  } else if (environment.data === 'overloaded') {
    cards = cards.flatMap((sample) => [
      sample,
      ...Array.from({ length: 15 }, (_, index) => {
        const suffix = `-${index + 2}`
        return {
          ...sample,
          ptyId: null,
          paneKey: `${sample.paneKey}${suffix}`,
          worktreeId: `${sample.worktreeId}${suffix}`,
          worktreeName: `${sample.worktreeName}${suffix}`,
          tabId: `${sample.tabId}${suffix}`
        }
      })
    ])
  }
  return {
    generatedAt: 1,
    showIdle,
    cards: cards.map((sample) => ({
      ...sample,
      ...(environment.connection !== 'local'
        ? { hostKind: 'ssh', hostLabel: 'Build host', executionHostId: 'ssh:storybook' }
        : {}),
      ...(environment.content === 'longNames'
        ? {
            conversationName: `${sample.worktreeName}: a long conversation about workspace migration and reconciliation`
          }
        : environment.content === 'unicode'
          ? { conversationName: `移行 · ${sample.worktreeName}` }
          : {})
    })),
    filterOptions: {
      projects: dashboardRepos.map(({ id, displayName }) => ({ id, label: displayName })),
      workspaceStatuses: [reviewStatus, developmentStatus]
    }
  }
}

export function installDashboardDrawer() {
  const worktreesByRepo: AppState['worktreesByRepo'] = {}
  const tabsByWorktree: AppState['tabsByWorktree'] = {}
  const agentStatusByPaneKey: AppState['agentStatusByPaneKey'] = {}
  const now = Date.now()
  for (const sample of [attention, working, done, idle]) {
    const worktree: Worktree = {
      id: sample.worktreeId,
      repoId: sample.repoId,
      displayName: sample.worktreeName,
      path: sample.worktreeId.slice(sample.repoId.length + 2),
      head: 'a'.repeat(40),
      branch: `refs/heads/${sample.worktreeName}`,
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
      lastActivityAt: now
    }
    const tab: TerminalTab = {
      id: sample.tabId,
      ptyId: null,
      worktreeId: sample.worktreeId,
      title: sample.worktreeName,
      customTitle: sample.worktreeName,
      color: null,
      sortOrder: 0,
      createdAt: now
    }
    const at = sample.bucket === 'idle' ? now - 45 * 60_000 : now
    const entry: AgentStatusEntry = {
      paneKey: sample.paneKey,
      tabId: sample.tabId,
      worktreeId: sample.worktreeId,
      state: sample.dotState === 'idle' ? 'working' : sample.dotState,
      agentType: sample.agentType,
      prompt: sample.task,
      stateHistory: [],
      updatedAt: at,
      stateStartedAt: at,
      ...(sample.askSummary
        ? { interactivePrompt: JSON.stringify({ questions: [{ question: sample.askSummary }] }) }
        : {})
    }
    const worktrees = (worktreesByRepo[sample.repoId] ??= [])
    worktrees.push(worktree)
    tabsByWorktree[sample.worktreeId] = [tab]
    agentStatusByPaneKey[sample.paneKey] = entry
  }
  return installAppStoryState({
    repos: dashboardRepos,
    worktreesByRepo,
    tabsByWorktree,
    agentStatusByPaneKey,
    sidebarOpen: false,
    agentDashboardDrawerOpen: true,
    settings: getDefaultSettings('/storybook'),
    updateSettings: async (patch) =>
      useAppStore.setState(({ settings }) => ({
        settings: { ...getDefaultSettings('/storybook'), ...settings, ...patch }
      }))
  })
}
