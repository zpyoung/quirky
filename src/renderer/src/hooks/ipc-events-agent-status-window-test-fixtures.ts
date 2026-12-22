/* oxlint-disable anti-slop/no-module-mocking -- Vitest support module for the useIpcEvents specs, not shipped code, and it falls
   outside the *.test / *.spec / tests glob set. Inlining stubReactSyncEffect and stubAuxiliaryModules would duplicate them
   into those specs and push several past the max-lines ratchet. */
import type * as ReactModule from 'react'
import type * as CompletionNotifications from './agent-hook-completion-notifications'
import { vi, type Mock } from 'vitest'
import type {
  AgentStatusClearIpcPayload,
  MigrationUnsupportedPtyEntry
} from '../../../shared/agent-status-types'
import type {
  AgentStatusSetData,
  StoreLike,
  StoreSubscribeListener
} from './ipc-events-agent-status-store-test-fixtures'

export function buildWindowApi(args: {
  onSet: (cb: (data: AgentStatusSetData) => void) => () => void
  onClear?: (cb: (data: AgentStatusClearIpcPayload) => void) => () => void
  onLegacyWorkerTerminalRecovery?: (
    cb: (data: { paneKey: string; resolution: 'adopted' | 'exited' }) => void
  ) => () => void
  getSnapshot?: () => Promise<AgentStatusSetData[]>
  getMigrationUnsupportedSnapshot?: () => Promise<MigrationUnsupportedPtyEntry[]>
  drop?: (paneKey: string) => void
  runtime?: Record<string, unknown>
  ssh?: Record<string, unknown>
  ui?: Record<string, unknown>
  browser?: Record<string, unknown>
  updater?: Record<string, unknown>
  rateLimits?: Record<string, unknown>
  worktrees?: Record<string, unknown>
  runtimeEnvironments?: Record<string, unknown>
  repos?: Record<string, unknown>
}): Record<string, unknown> {
  return {
    api: {
      repos: { onChanged: () => () => {}, ...args.repos },
      automations: { onChanged: () => () => {} },
      worktrees: {
        onChanged: () => () => {},
        onGitStatusMetadataChanged: () => () => {},
        onHeadIdentitiesChanged: () => () => {},
        onBaseStatus: () => () => {},
        onRemoteBranchConflict: () => () => {},
        ...args.worktrees
      },
      ...(args.runtimeEnvironments ? { runtimeEnvironments: args.runtimeEnvironments } : {}),
      ui: {
        onStateChanged: () => () => {},
        onOpenSettings: () => () => {},
        consumePendingOpenSettings: () => Promise.resolve(false),
        onOpenFeatureTour: () => () => {},
        onToggleLeftSidebar: () => () => {},
        onToggleRightSidebar: () => () => {},
        onToggleWorktreePalette: () => () => {},
        onToggleFloatingTerminal: () => () => {},
        onOpenQuickOpen: () => () => {},
        onToggleQuickCommandsMenu: () => () => {},
        onOpenNewWorkspace: () => () => {},
        onOpenTasks: () => () => {},
        onJumpToWorktreeIndex: () => () => {},
        onJumpToTabIndex: () => () => {},
        onWorktreeHistoryNavigate: () => () => {},
        onActivateWorktree: () => () => {},
        onCreateTerminal: () => () => {},
        onRequestTerminalCreate: () => () => {},
        onPublishAgentLaunchTab: () => () => {},
        onRevealTerminalPane: () => () => {},
        onAgentLaunchPaneVerdict: () => () => {},
        onLaunchRecipe: () => () => {},
        onRequestTerminalTabMount: () => () => {},
        replyTerminalCreate: () => {},
        onSplitTerminal: () => () => {},
        onRenameTerminal: () => () => {},
        onFocusTerminal: () => () => {},
        onFocusEditorTab: () => () => {},
        onCloseSessionTab: () => () => {},
        onSessionTabCloseRequest: () => () => {},
        respondSessionTabClose: () => {},
        onMoveSessionTab: () => () => {},
        onOpenFileFromMobile: () => () => {},
        onOpenDiffFromMobile: () => () => {},
        onCloseTerminal: () => () => {},
        onSleepWorktree: () => () => {},
        onResumeSleepingAgents: () => () => {},
        onRequestTabCreate: () => () => {},
        onRequestRemoteCliBrowserScope: () => () => {},
        replyTabCreate: () => {},
        onRequestTabClose: () => () => {},
        replyTabClose: () => {},
        onRequestTabSetProfile: () => () => {},
        replyTabSetProfile: () => {},
        onCloseActiveTab: () => () => {},
        onCloseFloatingItem: () => () => {},
        onSelectFloatingIndex: () => () => {},
        onBrowserPageTabShortcut: () => () => {},
        onSwitchRecentTab: () => () => {},
        onToggleStatusBar: () => () => {},
        onFullscreenChanged: () => () => {},
        onTerminalZoom: () => () => {},
        getZoomLevel: () => 0,
        set: vi.fn(),
        ...args.ui
      },
      settings: { onChanged: () => () => {} },
      updater: {
        getStatus: () => Promise.resolve({ state: 'idle' }),
        onStatus: () => () => {},
        ...args.updater
      },
      browser: {
        onGuestLoadFailed: () => () => {},
        onPaneFocus: () => () => {},
        onOpenLinkInQuirkyTab: () => () => {},
        onSessionProfilesChanged: () => () => {},
        onNavigationUpdate: () => () => {},
        onActivateView: () => () => {},
        ...args.browser
      },
      rateLimits: {
        get: () => Promise.resolve({ limits: {}, lastUpdatedAt: Date.now() }),
        onUpdate: () => () => {},
        ...args.rateLimits
      },
      runtime: {
        getTerminalFitOverrides: () => Promise.resolve([]),
        getTerminalDrivers: () => Promise.resolve([]),
        getBrowserDrivers: () => Promise.resolve([]),
        onTerminalFitOverrideChanged: () => () => {},
        onTerminalDriverChanged: () => () => {},
        onBrowserDriverChanged: () => () => {},
        onClientHostedBrowserRowsChanged: () => () => {},
        getClientHostedBrowserRows: async () => [],
        ...args.runtime
      },
      ssh: {
        listTargets: () => Promise.resolve([]),
        listRemovedTargetLabels: () => Promise.resolve({}),
        listPortForwards: () => Promise.resolve([]),
        listDetectedPorts: () => Promise.resolve([]),
        getState: () => Promise.resolve(null),
        onStateChanged: () => () => {},
        onCredentialRequest: () => () => {},
        onCredentialResolved: () => () => {},
        onPortForwardsChanged: () => () => {},
        onDetectedPortsChanged: () => () => {},
        onTargetRemoved: () => () => {},
        ...args.ssh
      },
      notifications: { dispatch: vi.fn(async () => ({ delivered: false })) },
      agentStatus: {
        onSet: args.onSet,
        onClear: args.onClear ?? vi.fn(() => () => {}),
        onLegacyWorkerTerminalRecovery:
          args.onLegacyWorkerTerminalRecovery ?? vi.fn(() => () => {}),
        getSnapshot: args.getSnapshot ?? vi.fn(() => Promise.resolve([])),
        ...(args.getMigrationUnsupportedSnapshot
          ? { getMigrationUnsupportedSnapshot: args.getMigrationUnsupportedSnapshot }
          : {}),
        drop: args.drop ?? vi.fn()
      }
    }
  }
}

export function stubReactSyncEffect(): void {
  vi.doMock('react', async () => {
    const actual = await vi.importActual<typeof ReactModule>('react')
    return {
      ...actual,
      useEffect: (effect: () => void | (() => void)) => {
        effect()
      }
    }
  })
}

export function stubAuxiliaryModules(): void {
  vi.doMock('@/lib/ui-zoom', () => ({ applyUIZoom: vi.fn() }))
  vi.doMock('@/lib/worktree-activation', () => ({
    activateAndRevealWorktree: vi.fn(),
    ensureWorktreeHasInitialTerminal: vi.fn()
  }))
  vi.doMock('@/components/sidebar/visible-worktrees', () => ({
    getVisibleWorktreeIds: () => []
  }))
  vi.doMock('@/lib/editor-font-zoom', () => ({
    nextEditorFontZoomLevel: vi.fn(() => 0),
    computeEditorFontSize: vi.fn(() => 13)
  }))
  vi.doMock('@/components/settings/SettingsConstants', () => ({
    zoomLevelToPercent: vi.fn(() => 100),
    ZOOM_MIN: -3,
    ZOOM_MAX: 3
  }))
  vi.doMock('@/lib/zoom-events', () => ({ dispatchZoomLevelChanged: vi.fn() }))
}

type StoreDouble = {
  getState: () => unknown
  subscribe?: (listener: StoreSubscribeListener) => () => void
  setState?: unknown
}

export type MountIpcEventsOptions = Omit<Parameters<typeof buildWindowApi>[0], 'onSet'> & {
  onSet?: Parameters<typeof buildWindowApi>[0]['onSet']
  /** Extra module mocks; registered after the auxiliary stubs so they win. */
  mocks?: () => void
  windowMembers?: Record<string, unknown>
}

/** Runs useIpcEvents once against the given store and a stubbed preload. */
export async function mountIpcEvents(
  store: StoreDouble,
  { mocks, windowMembers, onSet = () => () => {}, ...api }: MountIpcEventsOptions = {}
): Promise<{ unmount: () => void; mountAgain: () => void }> {
  let cleanup: void | (() => void)
  vi.doMock('react', async () => {
    const actual = await vi.importActual<typeof ReactModule>('react')
    return {
      ...actual,
      useEffect: (effect: () => void | (() => void)) => {
        cleanup = effect()
      }
    }
  })
  vi.doMock('../store', () => ({
    useAppStore: { subscribe: () => () => {}, ...store }
  }))
  stubAuxiliaryModules()
  mocks?.()
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(),
    ...windowMembers,
    ...buildWindowApi({ onSet, ...api })
  })
  const { useIpcEvents: register } = await import('./useIpcEvents')
  register()
  return { unmount: () => cleanup?.(), mountAgain: () => register() }
}

type ClearListener = (data: AgentStatusClearIpcPayload) => void
type RecoveryListener = (data: { paneKey: string; resolution: 'adopted' | 'exited' }) => void

function registered<T>(listener: T | undefined, name: string): T {
  if (!listener) {
    throw new Error(`Expected the ${name} listener to be registered`)
  }
  return listener
}

type AgentStatusBridge = {
  unmount: () => void
  mountAgain: () => void
  observeCompletion: Mock
  emit: (data: AgentStatusSetData) => void
  clear: ClearListener
  recover: RecoveryListener
  publish: (previousState: StoreLike) => void
}

/** Mounts the hook and returns drivers for the agent-status channels it subscribed to. */
export async function mountAgentStatusBridge(
  storeState: StoreLike,
  options: MountIpcEventsOptions = {}
): Promise<AgentStatusBridge> {
  const observeCompletion = vi.fn()
  let setListener: ((data: AgentStatusSetData) => void) | undefined
  let clearListener: ClearListener | undefined
  let recoveryListener: RecoveryListener | undefined
  let storeListener: StoreSubscribeListener | undefined
  const hook = await mountIpcEvents(
    {
      getState: () => storeState,
      subscribe: (listener) => {
        storeListener = listener
        return () => {
          storeListener = undefined
        }
      }
    },
    {
      onSet: (listener) => {
        setListener = listener
        return () => {}
      },
      onClear: (listener) => {
        clearListener = listener
        return () => {}
      },
      onLegacyWorkerTerminalRecovery: (listener) => {
        recoveryListener = listener
        return () => {}
      },
      ...options,
      mocks: () => {
        // Spies through, so the real completion tracking still runs under every case.
        vi.doMock('./agent-hook-completion-notifications', async () => {
          const actual = await vi.importActual<typeof CompletionNotifications>(
            './agent-hook-completion-notifications'
          )
          observeCompletion.mockImplementation(actual.observeAgentHookCompletionForNotification)
          return { ...actual, observeAgentHookCompletionForNotification: observeCompletion }
        })
        options.mocks?.()
      }
    }
  )
  await Promise.resolve()
  return {
    ...hook,
    observeCompletion,
    emit: (data) => registered(setListener, 'agentStatus.onSet')(data),
    clear: (data) => registered(clearListener, 'agentStatus.onClear')(data),
    recover: (data) => registered(recoveryListener, 'legacy worker recovery')(data),
    publish: (previousState) =>
      registered(storeListener, 'useAppStore.subscribe')(storeState, previousState)
  }
}
