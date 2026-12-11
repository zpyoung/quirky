import { paneIdentity } from './runtime-terminal-pane-identity'
import { PORT_RANGE_EXHAUSTED_WARNING } from '../../shared/worktree/port-block-types'
import {
  ensureWorktreePortBlock,
  isPortRangeExhausted
} from '../ports/workspace-port-block-assignment'
import { QUIRKY_LAYOUT_OWNER_IS_MAIN } from '../../shared/layout-owner-switch'
import { shouldSeedWorktreePrimaryTerminal } from '../../shared/worktree-first-surface'
import { randomUUID } from 'node:crypto'
import { getProjectHostSetupWorktreeMeta } from '../../shared/project-host-setup-lookup'
import { resolveWorktreeCreateDisplayNameRequest } from '../ipc/worktree-display-name'
import type { RuntimeTerminalCreate } from '../../shared/runtime-types'
import type { CreateWorktreeResult } from '../../shared/worktree/create-types'
import type { Repo } from '../../shared/repo-types'
import type { TuiAgent } from '../../shared/tui-agent'
import type { WorktreeStartupLaunch } from '../../shared/worktree/launch-types'
import type { AgentLaunchRuntime } from '../../shared/agent-launch-runtime'
import {
  getRuntimeFolderWorkspaceInstanceId,
  mergeRuntimeFolderWorkspace
} from './runtime-folder-workspace'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type { RuntimeStore } from './runtime-store-contract'
import type { TerminalCreateOptions } from './runtime-terminal-contracts'
import type {
  WorktreeStartupDraftPaste,
  WorktreeStartupFollowup
} from './runtime-worktree-agent-startup'
import { hostWorktreeTargetForRepo } from '../persistence/host-qualified-worktree-meta'
import { prepareFolderWorkspaceSetup } from '../folder-workspace-hooks'
import { startRuntimeLocalWorktreeTerminals } from './runtime-local-worktree-terminal-startup'

type RuntimeFolderWorktreeCreateDeps = {
  store: RuntimeStore
  ptySpawnAvailable: boolean
  provisionInBackground?: () => boolean
  createTerminal: (
    selector: string,
    options: TerminalCreateOptions
  ) => Promise<RuntimeTerminalCreate>
  pasteDraft: (handle: string, draft: WorktreeStartupDraftPaste) => void
  sendFollowup: (handle: string, followup: WorktreeStartupFollowup) => void
  provision: Parameters<typeof startRuntimeLocalWorktreeTerminals>[0]['ports']['provision']
  invalidateResolvedWorktrees: () => void
  notifyWorktreesChanged: (repoId: string) => void
  emitCreated: (event: {
    kind: 'created'
    worktreeId: string
    path: string
    branch: string
  }) => void
  activate: (
    repoId: string,
    worktreeId: string,
    setup?: CreateWorktreeResult['setup'],
    startup?: WorktreeStartupLaunch,
    providesInitialSurface?: boolean
  ) => void
}

export async function createRuntimeFolderWorktree(args: {
  request: RuntimeManagedWorktreeCreateArgs
  repo: Repo
  startup?: WorktreeStartupLaunch
  startupFollowup?: WorktreeStartupFollowup
  /** What a host-built startup was quoted for, or the repair error it fails with. */
  startupLaunchRuntime?: AgentLaunchRuntime | Error
  createdWithAgent?: TuiAgent
  promisedAgentChat?: boolean
  onWorkspaceCreated?: (worktreeId: string) => void
  draftPaste?: WorktreeStartupDraftPaste
  deps: RuntimeFolderWorktreeCreateDeps
}): Promise<CreateWorktreeResult> {
  const { request, repo, deps } = args
  const now = Date.now()
  const settings = deps.store.getSettings()
  const instanceId = randomUUID()
  const worktreeId = getRuntimeFolderWorkspaceInstanceId(repo, instanceId)
  const displayNameRequest = resolveWorktreeCreateDisplayNameRequest(
    request.displayName,
    request.displayNameKind,
    request.name,
    request.cliProvenance?.kind === 'created-by-cli',
    request.nameWasGenerated === true
  )
  const resolvedFolderDisplayName = displayNameRequest.value
  const target = hostWorktreeTargetForRepo(worktreeId, repo)
  const persistedMeta = deps.store.setWorktreeMeta(target, {
    instanceId,
    ...getProjectHostSetupWorktreeMeta(deps.store.getProjectHostSetups?.() ?? [], repo),
    displayName: resolvedFolderDisplayName ?? request.name,
    ...(displayNameRequest.kind === 'user' && resolvedFolderDisplayName
      ? { displayNameIsPinned: true }
      : {}),
    lastActivityAt: now,
    createdAt: now,
    quirkyCreatedAt: now,
    quirkyCreationSource: 'runtime',
    quirkyCreationWorkspaceLayout: {
      path: settings.workspaceDir,
      nestWorkspaces: settings.nestWorkspaces
    },
    ...(request.automationProvenance ? { automationProvenance: request.automationProvenance } : {}),
    ...(request.cliProvenance ? { cliProvenance: request.cliProvenance } : {}),
    creatorProvenance: request.creatorProvenance ?? { kind: 'host' },
    ...(request.linkedIssue !== undefined ? { linkedIssue: request.linkedIssue } : {}),
    ...(request.linkedPR !== undefined ? { linkedPR: request.linkedPR } : {}),
    ...(request.linkedLinearIssue !== undefined
      ? { linkedLinearIssue: request.linkedLinearIssue }
      : {}),
    ...(request.linkedLinearIssueWorkspaceId !== undefined
      ? { linkedLinearIssueWorkspaceId: request.linkedLinearIssueWorkspaceId }
      : {}),
    ...(request.linkedLinearIssueOrganizationUrlKey !== undefined
      ? { linkedLinearIssueOrganizationUrlKey: request.linkedLinearIssueOrganizationUrlKey }
      : {}),
    ...(request.linkedGitLabIssue !== undefined
      ? { linkedGitLabIssue: request.linkedGitLabIssue }
      : {}),
    ...(request.linkedGitLabMR !== undefined ? { linkedGitLabMR: request.linkedGitLabMR } : {}),
    ...(request.linkedWorkItem !== undefined ? { linkedWorkItem: request.linkedWorkItem } : {}),
    ...(request.linkedItems !== undefined ? { linkedItems: request.linkedItems } : {}),
    ...(request.linkedTaskSourceContext !== undefined
      ? { linkedTaskSourceContext: request.linkedTaskSourceContext }
      : {}),
    ...(args.createdWithAgent ? { createdWithAgent: args.createdWithAgent } : {}),
    ...(request.comment !== undefined ? { comment: request.comment } : {}),
    ...(request.manualOrder !== undefined ? { manualOrder: request.manualOrder } : {}),
    ...(request.workspaceStatus !== undefined ? { workspaceStatus: request.workspaceStatus } : {})
  })
  const portBlock = ensureWorktreePortBlock(deps.store, target)
  const meta = portBlock ? { ...persistedMeta, portBlock } : persistedMeta
  args.onWorkspaceCreated?.(worktreeId)
  const worktree = mergeRuntimeFolderWorkspace(repo, worktreeId, meta)
  deps.invalidateResolvedWorktrees()
  deps.notifyWorktreesChanged(repo.id)
  deps.emitCreated({
    kind: 'created',
    worktreeId: worktree.id,
    path: worktree.path,
    branch: worktree.branch
  })
  const savedApprovals = deps.store.getUI?.().trustedQuirkyHooks
  const prepared = await prepareFolderWorkspaceSetup({
    repo,
    workspace: { id: worktree.id, name: worktree.displayName, path: worktree.path, portBlock },
    decision: request.runHooks ? 'run' : request.setupDecision,
    runInProcess:
      !deps.ptySpawnAvailable &&
      (request.runHooks === true || request.cliProvenance?.kind === 'created-by-cli'),
    approval: {
      explicit: request.runHooks === true,
      contentHash: request.approvedSetupHash,
      trusted: savedApprovals,
      uniqueRepoId: Boolean(
        savedApprovals && deps.store.getRepos().filter((row) => row.id === repo.id).length === 1
      )
    }
  })
  const shouldActivate = request.activate === true || request.runHooks === true
  let warning = prepared.warning
  let returnedSetup = prepared.setup
  let setupReceipt: CreateWorktreeResult['setupReceipt'] = prepared.setupTrustMismatch
    ? {
        requested: 'skip',
        hookFound: true,
        startupPolicy: 'start-immediately',
        state: 'skipped'
      }
    : undefined
  let didSpawnStartup = false
  let startupTerminal: CreateWorktreeResult['startupTerminal']
  // Switch point: main starts the agent even with no terminal service, so its pane shows why not.
  if (prepared.setup) {
    const started = await startRuntimeLocalWorktreeTerminals({
      ...args,
      worktree,
      setup: prepared.setup,
      request: { ...request, awaitTerminalProvisioning: true },
      ports: {
        ...deps,
        canSpawn: deps.ptySpawnAvailable,
        activate: (repoId, id, startup, failedSetup, _defaultTabs, providesInitialSurface) =>
          deps.activate(repoId, id, failedSetup, startup, providesInitialSurface)
      }
    })
    warning = started.warning
    returnedSetup = started.returnedSetup
    setupReceipt = {
      requested: request.runHooks ? 'run' : (request.setupDecision ?? 'inherit'),
      hookFound: true,
      startupPolicy: prepared.setup.waitForAgentStartup ? 'wait-for-setup' : 'start-immediately',
      state: started.didSpawnSetup ? 'running' : 'spawn_failed',
      ...(started.setupTerminalHandle ? { terminalHandle: started.setupTerminalHandle } : {})
    }
    if (started.didSpawnStartup) {
      startupTerminal = {
        spawned: true,
        handle: started.startupTerminalHandle ?? undefined,
        tabId: started.startupTerminalTabId ?? undefined,
        paneKey: started.startupTerminalPaneKey ?? undefined,
        ptyId: started.startupTerminalPtyId ?? undefined,
        surface: 'background'
      }
    }
  } else if (args.startup && (deps.ptySpawnAvailable || QUIRKY_LAYOUT_OWNER_IS_MAIN)) {
    try {
      const launchRuntime = args.startupLaunchRuntime
      if (launchRuntime instanceof Error && !QUIRKY_LAYOUT_OWNER_IS_MAIN) {
        throw launchRuntime
      }
      const terminal = await deps.createTerminal(`id:${worktree.id}`, {
        command: args.startup.command,
        ...(request.startupCwd ? { cwd: request.startupCwd } : {}),
        ...paneIdentity(request.startupPaneKey),
        env: args.startup.env,
        ...(args.startup.launchConfig ? { launchConfig: args.startup.launchConfig } : {}),
        ...(args.createdWithAgent ? { launchAgent: args.createdWithAgent } : {}),
        ...(launchRuntime instanceof Error
          ? { startFailure: launchRuntime }
          : launchRuntime
            ? { launchRuntime }
            : {}),
        ...(args.startup.viewMode ? { viewMode: args.startup.viewMode } : {}),
        startupCommandDelivery: args.startup.startupCommandDelivery,
        telemetry: args.startup.telemetry,
        // Switch point: a start main could not make stays in its pane, showing why.
        ...(QUIRKY_LAYOUT_OWNER_IS_MAIN ? { keepPaneOnStartFailure: true as const } : {}),
        ...(shouldActivate ? {} : { surfaceOwner: false })
      })
      if (args.draftPaste) {
        deps.pasteDraft(terminal.handle, args.draftPaste)
      }
      if (args.startupFollowup) {
        deps.sendFollowup(terminal.handle, args.startupFollowup)
      }
      didSpawnStartup = true
      startupTerminal = {
        spawned: true,
        handle: terminal.handle,
        ...(terminal.tabId ? { tabId: terminal.tabId } : {}),
        ...(terminal.paneKey ? { paneKey: terminal.paneKey } : {}),
        ...(terminal.ptyId ? { ptyId: terminal.ptyId } : {}),
        surface: 'background'
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      warning = `Failed to create the startup terminal for ${worktree.path}: ${message}`
      console.warn(`[worktree-create] ${warning}`)
    }
  }
  if (!prepared.setup && shouldActivate) {
    deps.activate(
      repo.id,
      worktree.id,
      undefined,
      // Switch point: a start main could not make stays main's to show, never the window's.
      QUIRKY_LAYOUT_OWNER_IS_MAIN
        ? undefined
        : args.startup && !didSpawnStartup
          ? args.startup
          : undefined,
      ...(args.promisedAgentChat && !args.startup ? ([true] as const) : [])
    )
  }
  if (
    !prepared.setup &&
    (!shouldActivate || deps.provisionInBackground?.() === true) &&
    deps.ptySpawnAvailable &&
    shouldSeedWorktreePrimaryTerminal({
      // Switch point: a failed agent start keeps its pane, so no shell is seeded beside it.
      hasPrimarySurface: didSpawnStartup || (QUIRKY_LAYOUT_OWNER_IS_MAIN && Boolean(args.startup)),
      // Background attribution-only creates have historically omitted the shell.
      callerProvidesSurface: args.promisedAgentChat === true || args.createdWithAgent !== undefined
    })
  ) {
    try {
      await deps.createTerminal(`id:${worktree.id}`, { surfaceOwner: false })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const initialWarning = `Failed to create the initial terminal for ${worktree.path}: ${message}`
      warning = warning
        ? `${warning} Also failed to create the initial terminal for ${worktree.path}: ${message}`
        : initialWarning
      console.warn(`[worktree-create] ${warning}`)
    }
  }
  return {
    worktree: {
      ...worktree,
      parentWorktreeId: null,
      childWorktreeIds: [],
      lineage: null,
      git: {
        path: worktree.path,
        head: worktree.head,
        branch: worktree.branch,
        isBare: worktree.isBare,
        isMainWorktree: worktree.isMainWorktree
      }
    },
    ...(returnedSetup ? { setup: returnedSetup } : {}),
    ...(setupReceipt ? { setupReceipt } : {}),
    ...(prepared.setupTrustMismatch ? { setupTrustMismatch: prepared.setupTrustMismatch } : {}),
    ...(startupTerminal ? { startupTerminal } : {}),
    ...(warning ? { warning } : {}),
    ...(portBlock === null && isPortRangeExhausted(deps.store)
      ? { portBlockWarning: PORT_RANGE_EXHAUSTED_WARNING }
      : {})
  }
}
