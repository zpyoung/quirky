import { basename, dirname } from 'node:path'
import { QuirkyRuntimeWithLedger } from './quirky-runtime-ledger'
import type { RpcCallerIdentity } from './rpc/rpc-caller-identity'
import { IssuesError } from '../../shared/issues/issues-error'
import type { IssueActor } from '../../shared/issues/issue-types'
import type { Repo } from '../../shared/repo-types'
import { getRepoExecutionHostId } from '../../shared/execution-host'
import {
  getRepoHostIdentityForParts,
  type HostScopedRepoKey
} from '../../shared/repo-host-identity'
import type { IssueTarget } from '../../shared/rpc-contract/issues-params'
import { LedgerError, type LedgerRequest, type LedgerResponse } from '../../shared/ledger'
import type { OrchestrationCompatibilityEvidence } from '../../shared/orchestration-compatibility-evidence'
import { isTuiAgent } from '../../shared/tui-agent-config'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import { ledgerDirectoryForStore } from '../ledger/ledger-service'
import type { LedgerCatalog } from '../ledger/ledger-owner-resolution'
import { IssueStore } from '../issues/issue-store'
import { IssuesService } from '../issues/issues-service'
import { projectKeyFor } from '../issues/issue-project-resolution'
import { isTranslatedLedgerOperation, translateLedgerRequest } from '../issues/ledger-translation'
import { PullRequestIssueLinker, type ObservedPullRequest } from '../issues/pr-issue-linking'
import {
  issuePullRequestCandidate,
  lookupIssuePullRequest,
  startIssuePullRequestPolling
} from '../issues/pr-issue-polling'

type IssueActorSource = {
  caller?: RpcCallerIdentity
  orchestrationCompatibilityEvidence?: OrchestrationCompatibilityEvidence
}

/** Owns the profile-scoped Issues service and publishes its changes to every client. */
export abstract class QuirkyRuntimeWithIssues extends QuirkyRuntimeWithLedger {
  private readonly issuesService: IssuesService | null = null
  private readonly issuesInitializationError: IssuesError | null = null
  private readonly issuePullRequestLinker: PullRequestIssueLinker | null = null
  private issuesMaintenanceQueued = false
  private issuesConversionPending = false
  private issuesCatalogAnnounced = false
  private issuesMaintenance: Promise<void> = Promise.resolve()

  constructor(...args: ConstructorParameters<typeof QuirkyRuntimeWithLedger>) {
    super(...args)
    const store = args[0]
    const dataFile = store?.getDataFile?.()
    if (!store || !dataFile) {
      return
    }
    try {
      const service = new IssuesService({
        db: new IssueStore({
          profileDirectory: () => store.getProfileStorageDirectory?.() ?? dirname(dataFile)
        }),
        catalog: () => this.listIssuesCatalog(),
        ledgerDirectory: ledgerDirectoryForStore(dataFile, basename(dirname(dataFile)))
      })
      service.onChange((change) => {
        const payload = { projectKeys: change.projectKeys, revision: change.revision }
        this.emitClientEvent({ type: 'issuesChanged', ...payload })
        this.notifier?.issuesChanged?.(payload)
      })
      this.issuesService = service
      this.issuePullRequestLinker = new PullRequestIssueLinker(service)
    } catch (error) {
      console.error('[issues] initialization failed', error)
      this.issuesInitializationError = new IssuesError(
        'unavailable',
        `Issues is unavailable: ${error instanceof Error ? error.message : String(error)}`
      )
      return
    }
    queueMicrotask(() => this.queueIssuesMaintenance({ convert: true }))
  }

  notifyWorktreesChanged(
    ...args: Parameters<QuirkyRuntimeWithLedger['notifyWorktreesChanged']>
  ): void {
    this.announceIssuesCatalog()
    super.notifyWorktreesChanged(...args)
  }

  protected notifyReposChanged(): void {
    this.announceIssuesCatalog()
    super.notifyReposChanged()
  }

  /** The service, or an `unavailable` error when the host has no profile storage or the store failed to open. */
  requireIssuesService(): IssuesService {
    if (this.issuesService) {
      return this.issuesService
    }
    throw (
      this.issuesInitializationError ??
      new IssuesError('unavailable', 'Issues requires a profile with persistent storage')
    )
  }

  /**
   * Who an `issues.*` or translated `ledger.*` call acts as: a verified agent session, a human at
   * the desktop or a paired device, or an unverified local caller treated as an unknown agent.
   */
  async resolveIssueActor(source: IssueActorSource, target?: IssueTarget): Promise<IssueActor> {
    const agent = await this.verifiedAgentActor(source.orchestrationCompatibilityEvidence)
    if (agent) {
      return agent
    }
    if (source.caller?.kind === 'desktop' || source.caller?.kind === 'paired-device') {
      return { kind: 'human' }
    }
    const worktreeId = this.worktreeIdFromTarget(target)
    return {
      kind: 'unknown-agent',
      ...(worktreeId ? await this.worktreeFacts(worktreeId) : {})
    }
  }

  /** Whether `request` would run on Issues rather than the old ledger store. */
  canTranslateLedgerForIssues(request: LedgerRequest): boolean {
    return this.issuesService !== null && isTranslatedLedgerOperation(request.operation)
  }

  /**
   * Answers an old-style ledger request from Issues. Null means the old ledger store should answer
   * instead, because Issues cannot open its database on this build.
   */
  async translateLedgerForIssues(
    request: LedgerRequest,
    actor: IssueActor
  ): Promise<LedgerResponse | null> {
    const service = this.issuesService
    if (!service || !isTranslatedLedgerOperation(request.operation)) {
      return null
    }
    try {
      return await translateLedgerRequest(request, actor, service, {
        runtime: {
          runtimeId: this.runtimeId,
          profileId: this.issuesProfileId()
        },
        catalog: () => this.listIssuesCatalog()
      })
    } catch (error) {
      if (error instanceof LedgerError && error.code === 'incompatible-store') {
        return null
      }
      throw error
    }
  }

  /** Links a polled pull request to the issues it names and closes them on merge. */
  async observeIssuePullRequest(input: ObservedPullRequest): Promise<void> {
    await this.issuePullRequestLinker?.observe(input)
  }

  startIssuePullRequestPolling(): () => void {
    const service = this.issuesService
    const store = this.store
    if (!service || !store) {
      return () => {}
    }
    return startIssuePullRequestPolling({
      candidates: async () => {
        const keys = service.projectKeysForPullRequestPolling()
        const repoIds = new Set<string>()
        for (const project of store.getProjects?.() ?? []) {
          if (keys.has(projectKeyFor(project.id))) {
            for (const repoId of project.sourceRepoIds) {
              repoIds.add(repoId)
            }
          }
        }
        if (repoIds.size === 0) {
          return []
        }
        const repos = new Map<HostScopedRepoKey, Repo>()
        for (const repo of store.getRepos()) {
          if (repoIds.has(repo.id)) {
            repos.set(getRepoHostIdentityForParts(repo.id, getRepoExecutionHostId(repo)), repo)
          }
        }
        return (await this.listResolvedWorktrees()).flatMap((worktree) => {
          const repo = worktree.hostId
            ? repos.get(getRepoHostIdentityForParts(worktree.repoId, worktree.hostId))
            : undefined
          const candidate = repo
            ? issuePullRequestCandidate(
                repo,
                worktree,
                this.getHostedReviewExecutionOptions(repo, 'background')?.localGitExecOptions
              )
            : null
          return candidate ? [candidate] : []
        })
      },
      lookup: lookupIssuePullRequest,
      observe: (observation) => this.observeIssuePullRequest(observation)
    })
  }

  private issuesProfileId(): string {
    const dataFile = this.store?.getDataFile?.()
    return dataFile ? basename(dirname(dataFile)) : ''
  }

  private async listIssuesCatalog(): Promise<LedgerCatalog> {
    const store = this.store
    return {
      projects: store?.getProjects?.() ?? [],
      groups: store?.getProjectGroups?.() ?? [],
      folders: store?.getFolderWorkspaces?.() ?? [],
      worktrees: await this.listResolvedWorktrees(),
      repos: this.listRepos()
    }
  }

  /** The first repo or worktree notification proves the catalog is loaded, so conversion reruns then. */
  private announceIssuesCatalog(): void {
    const first = !this.issuesCatalogAnnounced
    this.issuesCatalogAnnounced = true
    this.queueIssuesMaintenance({ convert: first })
  }

  private queueIssuesMaintenance(options: { convert: boolean }): void {
    if (!this.issuesService) {
      return
    }
    this.issuesConversionPending = this.issuesConversionPending || options.convert
    if (this.issuesMaintenanceQueued) {
      return
    }
    this.issuesMaintenanceQueued = true
    this.issuesMaintenance = this.issuesMaintenance
      .then(async () => {
        const convert = this.issuesConversionPending
        this.issuesMaintenanceQueued = false
        this.issuesConversionPending = false
        await this.runIssuesMaintenance(convert)
      })
      .catch((error) => {
        console.error('[issues] maintenance failed', error)
      })
  }

  private async runIssuesMaintenance(convert: boolean): Promise<void> {
    const service = this.issuesService
    if (!service) {
      return
    }
    await service.syncProjectIdentities()
    if (!convert) {
      return
    }
    const summary = await service.convertLedgers()
    if (summary.converted > 0 || summary.unplaced.length > 0) {
      console.info(
        `[issues] converted ${summary.converted} ledger entries, skipped ${summary.skipped}, unplaced ${summary.unplaced.length}`
      )
    }
  }

  private async verifiedAgentActor(
    evidence: OrchestrationCompatibilityEvidence | undefined
  ): Promise<IssueActor | null> {
    const authority = this.verifyOrchestrationCompatibilityCaller(evidence)
    if (!authority) {
      return null
    }
    const terminal = this.getOrchestrationDispatchAuthority(authority.terminalHandle)
    if (!terminal || terminal.processIncarnation !== authority.processIncarnation) {
      return null
    }
    const pty = this.ptysById.get(terminal.ptyId)
    if (!pty || !isTuiAgent(pty.launchAgent)) {
      return null
    }
    return {
      kind: 'agent',
      tool: pty.launchAgent,
      model: null,
      session: { terminalHandle: authority.terminalHandle, paneKey: authority.paneKey },
      ...(await this.worktreeFacts(pty.worktreeId))
    }
  }

  private worktreeIdFromTarget(target: IssueTarget | undefined): string | undefined {
    if (!target?.workspace) {
      return undefined
    }
    const scope = parseWorkspaceKey(target.workspace)
    if (scope?.type === 'folder') {
      return undefined
    }
    return scope?.type === 'worktree' ? scope.worktreeId : target.workspace
  }

  private async worktreeFacts(
    worktreeId: string
  ): Promise<{ worktreeId: string; branch?: string; commit?: string }> {
    const worktree = (await this.listResolvedWorktrees()).find((item) => item.id === worktreeId)
    return {
      worktreeId,
      ...(worktree?.branch ? { branch: worktree.branch } : {}),
      ...(worktree?.head ? { commit: worktree.head } : {})
    }
  }
}
