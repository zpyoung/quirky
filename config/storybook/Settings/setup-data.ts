import { createElement, Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { getProviderRuntimeContextKey } from '@/lib/provider-runtime-context'
import {
  emptyClaudeAccountsState,
  emptyCodexAccountsState
} from '@/runtime/runtime-provider-accounts-client'
import Settings from '@/components/settings/Settings'
import { useAppStore } from '@/store'
import type {
  DirectSshWorktreeFetchOptions,
  WorktreeFetchOptions
} from '@/store/slices/worktree-helpers'
import type { AppState } from '@/store/types'
import type { HostQualifiedDetectedWorktreeResult } from '../../../src/shared/detected-worktree-provider-contract'
import type { JiraConnectionStatus } from '../../../src/shared/jira-types'
import type { Repo } from '../../../src/shared/repo-types'
import type { WorkspaceCleanupReport } from '../../../src/shared/workspace-cleanup-run'
import {
  replaceProperty,
  setupSettings,
  updateSetupSettings,
  type SetupApi
} from '../Setup/setup-data'
import type { StoryEnvironment } from '../environment'

const idle = async () => {}
const disconnected = { connected: false, viewer: null }
const cleanupReport: WorkspaceCleanupReport = { runs: [], running: false, nextRunAt: null }

export const atlas: Repo = {
  id: 'atlas',
  path: '/projects/atlas',
  displayName: 'Atlas',
  badgeColor: '#6381c4',
  addedAt: 1,
  kind: 'git',
  worktreeBaseRef: 'origin/main',
  gitRemoteIdentity: {
    canonicalKey: 'git.example.invalid/studio/atlas',
    remoteName: 'origin',
    remoteUrl: 'https://git.example.invalid/studio/atlas.git'
  }
}

export const notes: Repo = {
  id: 'notes',
  path: '/projects/notes',
  displayName: 'Field Notes',
  badgeColor: '#589581',
  addedAt: 2,
  kind: 'folder',
  projectGroupId: 'studio'
}

export const buildCheckout: Repo = {
  ...atlas,
  id: 'atlas-build',
  displayName: 'Build checkout',
  path: '/srv/build/atlas',
  connectionId: 'build',
  executionHostId: 'ssh:build'
}

export const studio: AppState['projectGroups'][number] = {
  id: 'studio',
  name: 'Studio',
  parentPath: '/projects',
  parentGroupId: null,
  createdFrom: 'folder-scan',
  createdAt: 1,
  updatedAt: 1,
  tabOrder: 0,
  isCollapsed: false,
  color: null
}

export function settingsBridge({
  cleanup = 'ready',
  jira = disconnected
}: {
  cleanup?: 'ready' | 'unavailable'
  jira?: JiraConnectionStatus
} = {}): SetupApi {
  return {
    cli: {
      getInstallStatus: async () => ({
        platform: 'darwin',
        commandName: 'quirky',
        commandPath: '/usr/local/bin/quirky',
        pathDirectory: '/usr/local/bin',
        pathConfigured: true,
        launcherPath: '/Applications/Quirky.app',
        installMethod: 'symlink',
        supported: true,
        state: 'installed',
        currentTarget: '/Applications/Quirky.app',
        unsupportedReason: null,
        detail: null
      })
    },
    updater: { getVersion: async () => '2026.12.29', check: idle },
    skills: {
      freshnessInventory: async () => ({
        schemaVersion: 1,
        installations: [],
        eligibleUpdateNames: [],
        scanIssues: [],
        scannedAt: 1
      })
    },
    codexConfigSync: {
      status: async () => ({
        state: 'synced',
        reason: null,
        systemConfigPath: '/Users/story/.codex/config.toml'
      })
    },
    cursorAccounts: {
      getStatus: async () => ({
        signedIn: false,
        email: null,
        displayName: null,
        credentialSource: null,
        planType: null,
        tokenFresh: false,
        error: null
      })
    },
    grokAccounts: {
      getStatus: async () => ({
        signedIn: false,
        email: null,
        teamId: null,
        tokenFresh: false,
        error: null
      })
    },
    opencodeGoCredentials: { getStatus: async () => ({ apiKeyConfigured: false }) },
    codexAccounts: {
      getPendingLoginUrl: async () => null,
      onPendingLoginUrlChanged: () => () => {}
    },
    minimaxCredentials: {
      getStatus: async () => ({
        configured: false,
        cookieConfigured: false,
        apiKeyConfigured: false,
        cookieProtection: null,
        apiKeyProtection: null
      })
    },
    zcodePlanCredentials: {
      getStatus: async () => ({
        apiKeyConfigured: false,
        zcodeCliConfigured: false,
        apiKeyProtection: null
      })
    },
    runtimeEnvironments: { list: async () => [...useAppStore.getState().runtimeEnvironments] },
    fs: { readDir: async () => [] },
    importFromOrca: {
      detect: async () => ({ sourceFound: false, quirkyHasRepos: false, offerFirstRun: false })
    },
    settings: { listFonts: async () => ['JetBrains Mono'] },
    repos: { pickFolder: async () => '/projects/workspaces' },
    shell: { openUrl: idle, openPath: idle, pickRepoIconImage: async () => null },
    runtime: {
      cancelCall: () => {},
      call: async ({ method }) => {
        const id = 'settings-story'
        const success = (result: unknown) => ({
          id,
          ok: true as const,
          result,
          _meta: { runtimeId: id }
        })
        switch (method) {
          case 'skills.discover':
            return success({ skills: [], sources: [], scannedAt: 1 })
          case 'accounts.list':
            return success({
              claude: emptyClaudeAccountsState(),
              codex: emptyCodexAccountsState(),
              rateLimits: null
            })
          case 'linear.status':
            return success(disconnected)
          case 'jira.status':
            return success(jira)
          case 'jira.testConnection':
            return success({ ok: true })
          case 'repo.hooksCheck':
            return success({ hasHooks: false, hooks: null, mayNeedUpdate: false })
          case 'workspaceCleanup.report':
            if (cleanup === 'unavailable') {
              return {
                id,
                ok: false,
                error: { code: 'runtime_error', message: 'Fixture host disconnected' }
              }
            }
            return success(cleanupReport)
          case 'workspaceCleanup.preview':
            return success({ evaluatedAt: 1, rows: [] })
          default:
            return { id, ok: false, error: { code: 'method_not_found', message: method } }
        }
      }
    }
  }
}

function SettingsSessionCleanup({ restore }: { restore: () => void }): null {
  useEffect(() => restore, [restore])
  return null
}

export function SettingsFixture({
  environment,
  store,
  api,
  children
}: {
  environment: StoryEnvironment
  store?: Partial<AppState>
  api?: SetupApi
  children?: ReactNode
}): ReactNode {
  const [ready, setReady] = useState(false)
  const restoreSession = useRef<() => void>(null)
  const [install] = useState(() => () => {
    const settings = setupSettings(environment.theme)
    function fetchWorktrees(
      repoId: string,
      options: DirectSshWorktreeFetchOptions
    ): Promise<HostQualifiedDetectedWorktreeResult>
    function fetchWorktrees(repoId: string, options?: WorktreeFetchOptions): Promise<boolean>
    async function fetchWorktrees(
      _repoId: string,
      options?: WorktreeFetchOptions | DirectSshWorktreeFetchOptions
    ): Promise<boolean | HostQualifiedDetectedWorktreeResult> {
      if (!options || !('directSshAuthority' in options)) {
        return true
      }
      return {
        status: 'authority-unknown',
        providerRequestId:
          'settings-story' as HostQualifiedDetectedWorktreeResult['providerRequestId'],
        executionHostId: options.executionHostId
      }
    }
    const seed: Partial<AppState> = {
      settings,
      repos: [],
      activeRepoId: null,
      projects: [],
      projectHostSetups: [],
      projectGroups: [],
      runtimeEnvironments: [],
      runtimeEnvironmentCatalogHydrated: true,
      remoteServerUpdates: new Map(),
      remoteServerUpdatesChecking: false,
      remoteServerUpdatesLastCheckedAt: null,
      settingsSearchInputQuery: '',
      settingsSearchQuery: '',
      settingsNavigationTarget: null,
      settingsProjectHostSelection: {},
      settingsProjectSetupSelection: {},
      fetchSettings: idle,
      fetchKeybindings: idle,
      refreshModelStates: idle,
      fetchWorktrees,
      closeSettingsPage: () => {},
      fetchInactiveClaudeAccountUsage: idle,
      fetchInactiveCodexAccountUsage: idle,
      loadWorktreeVisibilityDefaults: async () => ({
        defaults: { external: 'hide' },
        sourceDefaultsSupported: true
      }),
      updateSettings: updateSetupSettings,
      updateSettingsOrThrow: updateSetupSettings,
      updateRepo: async (id, update) => {
        useAppStore.setState(({ repos }) => ({
          repos: repos.map((repo) =>
            repo.id === id
              ? {
                  ...repo,
                  displayName: update.displayName ?? repo.displayName,
                  badgeColor: update.badgeColor ?? repo.badgeColor
                }
              : repo
          )
        }))
        return true
      },
      preflightStatus: {
        git: { installed: true },
        gh: { installed: false, authenticated: false },
        glab: { installed: false, authenticated: false }
      },
      preflightStatusChecked: true,
      preflightStatusContextKey: 'host',
      preflightStatusLoading: false,
      preflightStatusError: null,
      preflightStatusHost: null,
      refreshPreflightStatus: idle,
      linearStatus: disconnected,
      linearStatusChecked: true,
      checkLinearConnection: idle,
      linearStatusContextKey: getProviderRuntimeContextKey(store?.settings ?? settings),
      jiraStatus: disconnected,
      jiraStatusChecked: true,
      checkJiraConnection: idle,
      jiraStatusContextKey: getProviderRuntimeContextKey(store?.settings ?? settings),
      ...store
    }
    const existing: SetupApi = window.api ?? {}
    const bridge = api ?? settingsBridge()
    const overrides = Object.fromEntries(
      Object.entries(bridge).map(([key, methods]) => [
        key,
        { ...existing[key as keyof SetupApi], ...methods }
      ])
    )
    const restoreApi = replaceProperty(window, 'api', { ...existing, ...overrides })
    const previous = Object.fromEntries(
      Object.entries(useAppStore.getState()).filter(([key]) => Object.hasOwn(seed, key))
    )
    useAppStore.setState(seed)
    return () => {
      useAppStore.setState(previous)
      restoreApi()
    }
  })
  const [restore] = useState(() => () => {
    restoreSession.current?.()
    restoreSession.current = null
  })
  useEffect(() => {
    restoreSession.current = install()
    setReady(true)
  }, [install])

  return createElement(
    Fragment,
    null,
    ready &&
      createElement(
        'div',
        { className: 'flex h-[760px] min-h-0 w-full bg-background text-foreground' },
        children ?? createElement(Settings)
      ),
    // This sibling cleans up after Settings' passive effects have unsubscribed and canceled RPCs.
    createElement(SettingsSessionCleanup, { restore })
  )
}
