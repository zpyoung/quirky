import { gitDiffLegacyOptions } from '../../../shared/git-diff-legacy-encoding'
import type { QuirkyRuntimeWithScheduleMobileSessionTabsChanged } from '../session-tabs/session-tabs-change-publication'
import type { QuirkyRuntimeWithResolveBrowserNetworkExecutionHostForWorktree } from '../terminal/launch/terminal-workspace-scope'
import type { QuirkyRuntimeWithTransitionGraphReloadToTerminalState } from '../session-graph/session-graph-authority'
import { RuntimeHeadlessTabGroups } from '../session-tabs/headless-tab-group-moves'
import type {
  BrowserTabInfo,
  RuntimeMarkdownReadTabResult,
  RuntimeMarkdownSaveTabResult,
  RuntimeMobileSessionTabGroup,
  RuntimeMobileSessionTabsSnapshot
} from '../../../shared/runtime-types'
import type { ResolvedWorktree } from '../runtime-worktree-path-identity'
import type { Repo } from '../../../shared/repo-types'
import {
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host'
import { getLocalProjectWorktreeGitOptions } from '../../project-runtime-git-options'
import { resolveWorktreeHostRouting } from '../worktree-launch-host-repo'
import { isFloatingWorkspaceSelector } from '../../../shared/floating-workspace-worktree'
import {
  readMarkdownTabFromDisk,
  saveMarkdownTabToDisk,
  type ListedMarkdownTab,
  type MarkdownTabDiskHost
} from '../markdown-tab-disk-documents'
import { createMarkdownTabDiskHost } from '../markdown-tab-disk-host'
import type { WorkspaceSessionState } from '../../../shared/workspace-session-state-types'
import type {
  GitFolderScmMutation,
  GitScmOperation,
  GitScmReply,
  GitScmTarget
} from '../../../shared/git-graph-types'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { folderWorkspaceKey } from '../../../shared/workspace-scope'
import { isLocalHookConnectionId } from '../../../shared/wsl-hook-relay-contract'
import { createLocalGitProvider } from '../../providers/local-git-provider'
import {
  localGitOptionsForTarget,
  normalizeRuntimeGitRelativePath,
  requireRuntimeGitProvider
} from '../runtime-git-command-target'
import {
  listFolderScmRepositories,
  resolveFolderScmFile,
  resolveFolderScmRepository
} from '../runtime-folder-scm-target'
import { runRuntimeScmOperation } from '../runtime-scm-commands'
import { getGitBlame } from '../../git/source-control/git-blame'
import {
  readGitPausedOperation,
  updateGitPausedOperation
} from '../../git/source-control/git-paused-operation'
import { switchGitScmBranch } from '../../git/guarded-scm-mutations'
import { gitExecFileAsync } from '../../git/runner'
import { resolveGitDir } from '../../git/source-control/resolve-git-dir'
import { runWithGitOperationLock } from '../../../shared/git-operation-lock'
import { remoteRpcResultExceedsContentBudget } from '../../../shared/remote-rpc-content-budget'

export abstract class QuirkyRuntimeWithPersistHeadlessTerminalTitle extends RuntimeHeadlessTabGroups {
  protected abstract getListedBrowserTabsByPageId(worktreeId: string): Map<string, BrowserTabInfo>
  abstract notifyBranchRenamed(repoId: string): void
  protected abstract resolveMobileMarkdownWorktreeId(
    ...args: Parameters<
      QuirkyRuntimeWithScheduleMobileSessionTabsChanged['resolveMobileMarkdownWorktreeId']
    >
  ): ReturnType<
    QuirkyRuntimeWithScheduleMobileSessionTabsChanged['resolveMobileMarkdownWorktreeId']
  >
  protected abstract floatingWorkspaceToResolvedWorktree(
    ...args: Parameters<
      QuirkyRuntimeWithResolveBrowserNetworkExecutionHostForWorktree['floatingWorkspaceToResolvedWorktree']
    >
  ): ReturnType<
    QuirkyRuntimeWithResolveBrowserNetworkExecutionHostForWorktree['floatingWorkspaceToResolvedWorktree']
  >
  protected abstract resolveFloatingWorkspacePath(
    ...args: Parameters<
      QuirkyRuntimeWithResolveBrowserNetworkExecutionHostForWorktree['resolveFloatingWorkspacePath']
    >
  ): ReturnType<
    QuirkyRuntimeWithResolveBrowserNetworkExecutionHostForWorktree['resolveFloatingWorkspacePath']
  >
  protected abstract resolveFolderWorkspaceLaunchScope(
    ...args: Parameters<
      QuirkyRuntimeWithTransitionGraphReloadToTerminalState['resolveFolderWorkspaceLaunchScope']
    >
  ): ReturnType<
    QuirkyRuntimeWithTransitionGraphReloadToTerminalState['resolveFolderWorkspaceLaunchScope']
  >

  // Persist a manual terminal rename so a headless rebuild keeps the title
  // instead of reverting to the generated/default one.
  protected persistHeadlessTerminalTitle(
    worktreeId: string,
    tabId: string,
    title: string | null
  ): void {
    this.updateHeadlessWorkspaceContent(worktreeId, (session) => {
      const tabs = session.tabsByWorktree[worktreeId]
      if (!tabs?.some((tab) => tab.id === tabId)) {
        return null
      }
      return {
        ...session,
        tabsByWorktree: {
          ...session.tabsByWorktree,
          [worktreeId]: tabs.map((tab) => (tab.id === tabId ? { ...tab, customTitle: title } : tab))
        }
      }
    })
  }

  private updateHeadlessWorkspaceContent(
    worktreeId: string,
    update: (session: WorkspaceSessionState) => WorkspaceSessionState | null
  ): void {
    const session = this.getWorkspaceSessionForWorktree(worktreeId)
    if (!session || !this.store?.setWorkspaceSession) {
      return
    }
    const write = this.setWorkspaceSessionForWorktree.bind(this)
    const next = update(session)
    if (next) {
      write(worktreeId, next)
    }
  }

  protected normalizeMobileSessionTabOrder(
    snapshot: RuntimeMobileSessionTabsSnapshot | undefined,
    targetGroup: RuntimeMobileSessionTabGroup,
    tabOrder: readonly string[]
  ): string[] {
    const normalized: string[] = []
    const seen = new Set<string>()
    for (const tabId of tabOrder) {
      const hostTabId = this.resolveMobileSessionHostTabId(snapshot, tabId)
      if (!hostTabId) {
        throw new Error('invalid_tab_order')
      }
      if (seen.has(hostTabId)) {
        throw new Error('duplicate_tab_order')
      }
      seen.add(hostTabId)
      normalized.push(hostTabId)
    }

    const returnedIds = this.collectPublicMobileSessionTabIds(snapshot)
    const expected = targetGroup.tabOrder
      .map((tabId) => this.resolveMobileSessionHostTabId(snapshot, tabId) ?? tabId)
      // Why: clients reorder the sanitized session.tabs.list model; raw groups
      // can still contain stale browser ids hidden from paired web clients.
      .filter((tabId) => returnedIds.has(tabId))
    const structuredIds = expected.filter((tabId) =>
      snapshot?.tabs.some((tab) => tab.type === 'agent-session' && tab.id === tabId)
    )
    if (structuredIds.some((tabId) => !seen.has(tabId))) {
      if (structuredIds.some((tabId) => seen.has(tabId))) {
        throw new Error('invalid_tab_order')
      }
      const visibleExpected = expected.filter((tabId) => !structuredIds.includes(tabId))
      if (
        normalized.length !== visibleExpected.length ||
        visibleExpected.some((tabId) => !seen.has(tabId))
      ) {
        throw new Error('invalid_tab_order')
      }
      for (const tabId of structuredIds) {
        normalized.splice(Math.min(expected.indexOf(tabId), normalized.length), 0, tabId)
      }
      return normalized
    }
    // Why: reorder is a pure permutation of one existing group. Missing or
    // extra ids would let a paired web client silently move/lose host tabs.
    if (normalized.length !== expected.length || expected.some((tabId) => !seen.has(tabId))) {
      throw new Error('invalid_tab_order')
    }
    return normalized
  }

  protected collectPublicMobileSessionTabIds(
    snapshot: RuntimeMobileSessionTabsSnapshot | undefined
  ): Set<string> {
    const ids = new Set<string>()
    if (!snapshot) {
      return ids
    }
    const liveBrowserTabsByPageId = this.getListedBrowserTabsByPageId(snapshot.worktree)
    for (const tab of snapshot.tabs) {
      if (tab.type === 'browser') {
        const liveTab = tab.browserPageId
          ? liveBrowserTabsByPageId.get(tab.browserPageId)
          : undefined
        if (!liveTab) {
          continue
        }
        ids.add(tab.id)
        ids.add(tab.browserWorkspaceId)
        continue
      }
      ids.add(tab.id)
      if (tab.type === 'terminal') {
        ids.add(tab.parentTabId)
      }
    }
    return ids
  }

  protected resolveMobileSessionHostTabId(
    snapshot: RuntimeMobileSessionTabsSnapshot | undefined,
    tabId: string
  ): string | null {
    const tab =
      snapshot?.tabs.find((candidate) => candidate.id === tabId) ??
      snapshot?.tabs.find(
        (candidate) => candidate.type === 'terminal' && candidate.parentTabId === tabId
      ) ??
      snapshot?.tabs.find(
        (candidate) => candidate.type === 'browser' && candidate.browserWorkspaceId === tabId
      )
    if (!tab) {
      return null
    }
    return tab.type === 'terminal' ? tab.parentTabId : tab.id
  }

  async readMobileMarkdownTab(
    worktreeSelector: string,
    tabId: string
  ): Promise<RuntimeMarkdownReadTabResult> {
    const worktreeId = await this.resolveMobileMarkdownWorktreeId(worktreeSelector, tabId)
    return await readMarkdownTabFromDisk(
      this.markdownTabDiskHost(),
      worktreeId,
      this.listedMarkdownTab(worktreeId, tabId)
    )
  }

  async saveMobileMarkdownTab(
    worktreeSelector: string,
    tabId: string,
    baseVersion: string,
    content: string
  ): Promise<RuntimeMarkdownSaveTabResult> {
    const worktreeId = await this.resolveMobileMarkdownWorktreeId(worktreeSelector, tabId)
    return await saveMarkdownTabToDisk(
      this.markdownTabDiskHost(),
      worktreeId,
      this.listedMarkdownTab(worktreeId, tabId),
      baseVersion,
      content
    )
  }

  private listedMarkdownTab(worktreeId: string, tabId: string): ListedMarkdownTab {
    const tab = this.mobileSessionTabsByWorktree
      .get(worktreeId)
      ?.tabs.find((candidate) => candidate.type === 'markdown' && candidate.id === tabId)
    if (tab?.type !== 'markdown') {
      throw new Error('tab_not_found')
    }
    return tab
  }

  private markdownTabDiskHost(): MarkdownTabDiskHost {
    return createMarkdownTabDiskHost({
      requireStore: () => this.requireStore(),
      getWorkspaceSessionForWorktree: (worktreeId) =>
        this.getWorkspaceSessionForWorktree(worktreeId),
      resolveRuntimeFileTarget: (selector) => this.resolveRuntimeFileTarget(selector),
      callEnvironment: (environmentId, method, params, expectedPairingRevision) =>
        this.callOrchestrationWorkerServer(
          environmentId,
          method,
          params,
          undefined,
          undefined,
          expectedPairingRevision === undefined
            ? undefined
            : { expectedEnvironmentPairingRevision: expectedPairingRevision }
        ),
      environmentPairingRevision: (environmentId) =>
        this.resolveOrchestrationWorkerServer(environmentId).pairingRevision
    })
  }

  protected abstract hasWorkingTerminalAgent(workspaceId: string): Promise<boolean>

  protected async assertRuntimeCheckoutIdle(workspaceId: string): Promise<void> {
    const workingChat = this.getAgentStatusSnapshotFn?.().some(
      (row) =>
        row.worktreeId === workspaceId &&
        row.structuredHost !== undefined &&
        isLocalHookConnectionId(row.connectionId) &&
        !row.restoredUnconfirmed &&
        !row.providerSessionOnly &&
        row.workingMode !== 'monitoring' &&
        (row.state === 'working' || row.state === 'blocked')
    )
    if (workingChat || (await this.hasWorkingTerminalAgent(workspaceId))) {
      throw new Error(
        'Wait for the active agent to finish or stop it before changing this checkout.'
      )
    }
  }

  async runRuntimeScm(
    scope: GitScmTarget,
    command: GitScmOperation,
    signal?: AbortSignal,
    maxContentBytes?: number
  ): Promise<GitScmReply> {
    const legacyOptions =
      command.kind === 'commit-diff' || command.kind === 'file-diff'
        ? gitDiffLegacyOptions(this.requireStore().getSettings().gitDiffLegacyEncoding)
        : undefined
    if ('worktree' in scope) {
      if (command.kind === 'repositories' || command.kind === 'blame-file') {
        throw new Error('Select a folder workspace for this Source Control action.')
      }
      const target = await this.resolveRuntimeGitTarget(scope.worktree)
      const result = await runRuntimeScmOperation(
        target.worktree.path,
        requireRuntimeGitProvider(target, legacyOptions),
        command,
        {
          ...localGitOptionsForTarget(target),
          signal,
          ...(command.kind === 'switch' || command.kind === 'commit-action'
            ? { assertCheckoutIdle: () => this.assertRuntimeCheckoutIdle(target.worktree.id) }
            : {})
        },
        maxContentBytes
      )
      if (command.kind === 'switch') {
        // An explicitly selected branch is not a disposable branch created for this workspace.
        this.requireStore().setWorktreeMeta(
          hostWorktreeTarget({ id: target.worktree.id, hostId: target.executionHostId }),
          { preserveBranchOnDelete: true }
        )
      }
      if (command.kind === 'switch' || command.kind === 'commit-action') {
        this.notifyBranchRenamed(target.worktree.repoId)
      }
      return result
    }
    const store = this.requireStore()
    if (command.kind === 'repositories') {
      return {
        kind: 'repositories',
        paths: await listFolderScmRepositories(store, scope.folderWorkspaceId)
      }
    }
    if (command.kind === 'blame-file') {
      const file = await resolveFolderScmFile(store, scope.folderWorkspaceId, command.filePath)
      if (!file) {
        return { kind: 'blame-file', blame: { kind: 'unavailable' } }
      }
      const blame = await getGitBlame(file.gitRoot, file.filePath, { signal }, command.knownHeadOid)
      return {
        kind: 'blame-file',
        repositoryPath: file.gitRoot,
        blame:
          blame.kind === 'ready' &&
          maxContentBytes !== undefined &&
          remoteRpcResultExceedsContentBudget(blame, maxContentBytes, ['headText'])
            ? { kind: 'too-large' }
            : blame
      }
    }
    if (!scope.repositoryPath) {
      throw new Error('Select a repository in this folder workspace.')
    }
    const path = await resolveFolderScmRepository(
      store,
      scope.folderWorkspaceId,
      scope.repositoryPath
    )
    return runRuntimeScmOperation(
      path,
      createLocalGitProvider({ signal, ...legacyOptions }),
      command,
      {
        signal,
        ...(command.kind === 'switch' || command.kind === 'commit-action'
          ? {
              assertCheckoutIdle: () =>
                this.assertRuntimeCheckoutIdle(folderWorkspaceKey(scope.folderWorkspaceId))
            }
          : {})
      },
      maxContentBytes
    )
  }

  async runRuntimeFolderScmMutation(
    target: { folderWorkspaceId: string; repositoryPath: string },
    command: GitFolderScmMutation,
    signal?: AbortSignal
  ): Promise<GitScmReply> {
    const path = await resolveFolderScmRepository(
      this.requireStore(),
      target.folderWorkspaceId,
      target.repositoryPath
    )
    if (command.kind === 'paused-operation') {
      const request = command.request
      await updateGitPausedOperation(
        path,
        'path' in request
          ? { ...request, path: normalizeRuntimeGitRelativePath(request.path, path) }
          : request,
        { signal }
      )
      return { kind: 'done' }
    }
    if (command.kind === 'switch') {
      await switchGitScmBranch(
        path,
        command.branch,
        command.mode,
        {
          signal,
          assertCheckoutIdle: () =>
            this.assertRuntimeCheckoutIdle(folderWorkspaceKey(target.folderWorkspaceId))
        },
        command.expectedHead,
        true
      )
      return { kind: 'done' }
    }
    const gitDir = await resolveGitDir(path)
    return runWithGitOperationLock(gitDir, signal, async () => {
      const [operation, conflicts] = await Promise.all([
        readGitPausedOperation(path, { signal }),
        gitExecFileAsync(['diff', '--name-only', '--diff-filter=U', '-z'], { cwd: path, signal })
      ])
      if (operation || conflicts.stdout) {
        throw new Error('Resolve or finish the Git operation before editing the index here.')
      }
      return runRuntimeScmOperation(path, createLocalGitProvider({ signal }), command, { signal })
    })
  }

  // Why: `getRepo(id)` is host-blind and never read `worktree.hostId`, which outranks every repo
  // row. One id can name rows on local, SSH and runtime hosts at once, so an arbitrary row decided
  // the execution host for ~36 downstream Git dispatches: a worktree on one SSH host routed to
  // another, and a runtime host's *nested* target got dialled in this client's namespace (#11163).
  protected async resolveRuntimeGitTarget(worktreeSelector: string): Promise<{
    worktree: ResolvedWorktree
    repo?: Repo
    executionHostId: ExecutionHostId
    localGitOptions?: { wslDistro?: string }
  }> {
    const folder = await this.resolveFolderWorkspaceTarget(worktreeSelector)
    if (folder) {
      return folder
    }
    const store = this.requireStore()
    const worktree = await this.resolveWorktreeSelector(worktreeSelector)
    const routing = resolveWorktreeHostRouting(store.getRepos(), worktree)
    if (routing.kind === 'ambiguous') {
      throw new Error('worktree_execution_host_unresolved')
    }
    const executionHostId = routing.kind === 'resolved' ? routing.hostId : LOCAL_EXECUTION_HOST_ID
    // Metadata only (shared-link paths, source-control AI defaults); routing is `executionHostId`.
    const repo =
      (routing.kind === 'resolved' ? routing.repo : null) ?? store.getRepo(worktree.repoId)
    const localGitOptions =
      repo && executionHostId === LOCAL_EXECUTION_HOST_ID
        ? getLocalProjectWorktreeGitOptions(store, repo)
        : {}
    return { worktree, repo, executionHostId, localGitOptions }
  }

  /**
   * A folder workspace has no repo row to disagree with; its own inference already threw on an
   * ambiguous one, and it is never hosted by a runtime environment. Null for any other selector.
   */
  private async resolveFolderWorkspaceTarget(
    worktreeSelector: string
  ): Promise<{ worktree: ResolvedWorktree; executionHostId: ExecutionHostId } | null> {
    const scope = await this.resolveFolderWorkspaceLaunchScope(worktreeSelector)
    return scope?.folderWorkspace
      ? {
          worktree: this.folderWorkspaceToResolvedWorktree(scope.folderWorkspace),
          executionHostId: getConnectionExecutionHostId(scope.connectionId)
        }
      : null
  }

  // Why: same defect as `resolveRuntimeGitTarget` above, in ~30 filesystem dispatches. `getRepo(id)`
  // is host-blind and never read `worktree.hostId`, and the `connectionId` it returned spelled
  // "runtime host", "unresolved" and "genuinely local" all as `undefined` (#11163).
  async resolveRuntimeFileTarget(worktreeSelector: string): Promise<{
    worktree: ResolvedWorktree
    executionHostId: ExecutionHostId
  }> {
    // The floating workspace has no row to resolve. Answering here rather than at each caller
    // keeps one resolver authoritative for "where does this workspace live".
    if (isFloatingWorkspaceSelector(worktreeSelector)) {
      return {
        worktree: this.floatingWorkspaceToResolvedWorktree(
          await this.resolveFloatingWorkspacePath()
        ),
        executionHostId: LOCAL_EXECUTION_HOST_ID
      }
    }
    const folder = await this.resolveFolderWorkspaceTarget(worktreeSelector)
    if (folder) {
      return folder
    }

    const store = this.requireStore()
    const worktree = await this.resolveWorktreeSelector(worktreeSelector)
    const routing = resolveWorktreeHostRouting(store.getRepos(), worktree)
    if (routing.kind === 'ambiguous') {
      throw new Error('worktree_execution_host_unresolved')
    }
    return {
      worktree,
      executionHostId: routing.kind === 'resolved' ? routing.hostId : LOCAL_EXECUTION_HOST_ID
    }
  }
}
