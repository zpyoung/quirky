import type { ExecutionHostId } from '../../shared/execution-host'
import { IssuesError } from '../../shared/issues/issues-error'
import type { IssueAttachment, IssueAttachmentChunk } from '../../shared/issues/issue-attachments'
import type {
  DecisionCreateInput,
  DecisionUpdateInput,
  IssueClaimInput,
  IssueCommentInput,
  IssueAttachmentAppend,
  IssueAttachmentCommit,
  IssueAttachmentRead,
  IssueAttachmentRemove,
  IssueAttachmentStart,
  IssueCreateInput,
  IssueLabelSetInput,
  IssueLinkInput,
  IssueListQuery,
  IssueRef,
  IssueRelateInput,
  IssueSettingsInput,
  IssueStartWorkInput,
  IssueSummaryQuery,
  IssueTriageQuery,
  IssueTriageSeenInput,
  IssueUndoInput,
  IssueUpdateInput,
  IssueViewSaveInput
} from '../../shared/rpc-contract/issues-params'
import type {
  DecisionDetail,
  DecisionMutationResult,
  DecisionRecord,
  IssueActor,
  IssueClaimResult,
  IssueCreateResult,
  IssueDetail,
  IssueLabel,
  IssueListResult,
  IssueMutationResult,
  IssueProjectSettings,
  IssueRecord,
  IssueSavedView,
  IssueSummary,
  IssueTriageResult,
  LedgerConversionSummary
} from '../../shared/issues/issue-types'
import type Database from '../sqlite/sync-database'
import type { LedgerCatalog } from '../ledger/ledger-owner-resolution'
import type { IssueStore, IssueWriteOutcome, IssueWriteScope } from './issue-store'
import {
  type IssueTarget,
  projectIdentityFor,
  resolveProjectKey,
  resolveProjectKeys
} from './issue-project-resolution'
import { claimNextReady, startWorkOnIssue } from './issues-claim'
import { createIssue } from './issues-create'
import {
  insertDecision,
  loadDecisionsForProjects,
  patchDecision,
  requireDecision
} from './issues-decisions'
import {
  listLabels,
  listSavedViews,
  removeSavedView,
  setLabelColor,
  upsertSavedView
} from './issues-labels-views'
import { listIssues } from './issues-list'
import { findSubjectUid } from './issues-lookup'
import { syncProjectIdentities } from './issues-catalog-sync'
import {
  applySettings,
  ensureProject,
  readProject,
  settingsFor,
  storedProjectKeys,
  type ProjectIdentity
} from './issues-projects'
import { addRelation, removeLink, removeRelation, upsertLink } from './issues-relations'
import { requireIssue } from './issues-row-mapping'
import { readActivity } from './issues-activity'
import { buildSummary, changedByAgents, markTriageSeen, triageItems } from './issues-triage'
import { addComment, undoStatusChange, updateIssue } from './issues-update'
import { touchIssueRow } from './issues-writes'
import { convertLedgers, emptyConversionSummary, readLastConversion } from './ledger-conversion'
import {
  abortIssueAttachment,
  appendIssueAttachment,
  attachIssueFiles,
  beginIssueAttachment,
  listIssueAttachments,
  readIssueAttachmentChunk,
  removeIssueAttachment
} from './issues-attachments'

export type IssuesServiceOptions = {
  db: IssueStore
  catalog: () => LedgerCatalog | Promise<LedgerCatalog>
  ledgerDirectory?: string
  now?: () => number
}

export type IssuesChange = { projectKeys: string[]; revision: number }

/** Electron-free owner of every Issues read and write; one SQLite transaction per mutation. */
export class IssuesService {
  private readonly listeners = new Set<(change: IssuesChange) => void>()
  private openError: IssuesError | null = null
  private identityFingerprint: string | null = null

  constructor(private readonly options: IssuesServiceOptions) {}

  onChange(listener: (change: IssuesChange) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  async resolveProjectKey(
    target: IssueTarget,
    observedWorktreeHost?: ExecutionHostId
  ): Promise<string> {
    const catalog = await this.loadCatalog()
    if (observedWorktreeHost !== undefined && target.workspace !== undefined) {
      const index = catalog.worktrees.findIndex((worktree) => worktree.id === target.workspace)
      // Linked work stores only the worktree id, so an id shared by two hosts is not safe to use.
      if (
        catalog.worktrees[index]?.hostId !== observedWorktreeHost ||
        catalog.worktrees.some(
          (worktree, current) => current > index && worktree.id === target.workspace
        )
      ) {
        throw new IssuesError('not_found', 'Worktree ownership could not be confirmed')
      }
    }
    return resolveProjectKey(target, catalog, storedProjectKeys(this.readDb()))
  }

  async resolveProjectKeys(target: IssueTarget): Promise<string[]> {
    const catalog = await this.loadCatalog()
    return resolveProjectKeys(target, catalog, storedProjectKeys(this.readDb()))
  }

  /** Remaps rows under dead project keys; call at startup and when the catalog changes. */
  async syncProjectIdentities(): Promise<void> {
    await this.loadCatalog()
  }

  projectKeysForPullRequestPolling(): ReadonlySet<string> {
    const db = this.readDb()
    if (this.options.db.isReadOnly()) {
      return new Set()
    }
    return new Set(
      db
        .prepare('SELECT DISTINCT project_key FROM issues')
        .all()
        .flatMap((row) => (typeof row.project_key === 'string' ? [row.project_key] : []))
    )
  }

  async list(q: IssueListQuery): Promise<IssueListResult> {
    const keys = await this.resolveProjectKeys(q.target)
    const db = this.readDb()
    return {
      issues: listIssues(db, q, keys),
      revision: this.options.db.revision(),
      projectKeys: keys
    }
  }

  async get(ref: IssueRef): Promise<IssueDetail> {
    const keys = await this.optionalKeys(ref.target)
    const db = this.readDb()
    const issue = requireIssue(db, findSubjectUid(db, ref.id, keys, 'issue'))
    const attachments = listIssueAttachments(db, issue.uid)
    return {
      issue,
      activity: readActivity(db, issue.uid, issue.id),
      ...(attachments.length > 0 ? { attachments } : {})
    }
  }

  async create(
    input: IssueCreateInput,
    actor: IssueActor,
    attachmentOwner?: string
  ): Promise<IssueCreateResult> {
    const { key, identity } = await this.writableProject(input.target)
    return this.commit((scope) => {
      const result = createIssue(scope, key, identity, input, actor)
      if (result.kind === 'created' && input.attachmentIds?.length) {
        if (!attachmentOwner) {
          throw new IssuesError('invalid_argument', 'An attachment upload owner is required')
        }
        attachIssueFiles(scope, result.issue, input.attachmentIds, attachmentOwner)
      }
      return result
    }).value
  }

  async beginAttachment(input: IssueAttachmentStart, owner: string): Promise<IssueAttachment> {
    const { key } = await this.writableProject(input.target)
    return this.commit((scope) => beginIssueAttachment(scope, key, owner, input)).value
  }

  appendAttachment(input: IssueAttachmentAppend, owner: string): void {
    this.commit((scope) => appendIssueAttachment(scope, owner, input))
  }

  abortAttachment(id: string, owner: string): void {
    this.commit((scope) => abortIssueAttachment(scope, id, owner))
  }

  async attachFiles(input: IssueAttachmentCommit, owner: string): Promise<IssueMutationResult> {
    return this.mutateIssue(
      input.id,
      input.target,
      (scope, issue) => {
        attachIssueFiles(scope, issue, input.attachmentIds, owner)
      },
      true
    )
  }

  async readAttachment(input: IssueAttachmentRead): Promise<IssueAttachmentChunk> {
    const keys = await this.optionalKeys(input.target)
    const db = this.readDb()
    const issue = requireIssue(db, findSubjectUid(db, input.id, keys, 'issue'))
    if (keys && !keys.includes(issue.projectKey)) {
      throw new IssuesError('not_found', 'Issue attachment was not found')
    }
    return readIssueAttachmentChunk(db, issue.uid, input.attachmentId, input.offset)
  }

  async removeAttachment(input: IssueAttachmentRemove): Promise<IssueMutationResult> {
    return this.mutateIssue(
      input.id,
      input.target,
      (scope, issue) => {
        removeIssueAttachment(scope, issue, input.attachmentId)
      },
      true
    )
  }

  async update(input: IssueUpdateInput, actor: IssueActor): Promise<IssueMutationResult> {
    return this.mutateIssue(input.id, input.target, (scope, issue) => {
      updateIssue(scope, issue, input, actor)
    })
  }

  /** Applies every update in one transaction; any failure, such as a stale revision, rolls all back. */
  async updateMany(inputs: IssueUpdateInput[], actor: IssueActor): Promise<IssueRecord[]> {
    if (inputs.length === 0) {
      return []
    }
    const keysByInput: (string[] | null)[] = []
    for (const input of inputs) {
      keysByInput.push(await this.optionalKeys(input.target))
    }
    this.readDb()
    return this.commit((scope) =>
      inputs.map((input, index) => {
        const issue = requireIssue(
          scope.db,
          findSubjectUid(scope.db, input.id, keysByInput[index], 'issue')
        )
        updateIssue(scope, issue, input, actor)
        return requireIssue(scope.db, issue.uid)
      })
    ).value
  }

  async comment(input: IssueCommentInput, actor: IssueActor): Promise<IssueMutationResult> {
    return this.mutateIssue(input.id, input.target, (scope, issue) => {
      addComment(scope, issue, input.body, actor)
      touchIssueRow(scope, issue)
    })
  }

  async relate(input: IssueRelateInput, actor: IssueActor): Promise<IssueMutationResult> {
    return this.mutateIssue(input.id, input.target, (scope, issue) => {
      const other = requireIssue(
        scope.db,
        findSubjectUid(scope.db, input.otherId, [issue.projectKey], 'issue')
      )
      if (input.remove) {
        removeRelation(scope, issue, input.relation, other, actor)
      } else {
        addRelation(scope, issue, input.relation, other, actor)
      }
    })
  }

  async link(input: IssueLinkInput, actor: IssueActor): Promise<IssueMutationResult> {
    return this.mutateIssue(input.id, input.target, (scope, issue) => {
      if (input.remove) {
        removeLink(scope, issue, input.work, actor)
      } else {
        upsertLink(scope, issue, input.work, actor)
      }
    })
  }

  async startWork(input: IssueStartWorkInput, actor: IssueActor): Promise<IssueMutationResult> {
    return this.mutateIssue(input.id, input.target, (scope, issue) => {
      startWorkOnIssue(scope, issue, input, actor)
    })
  }

  async claim(input: IssueClaimInput, actor: IssueActor): Promise<IssueClaimResult> {
    const key = await this.resolveProjectKey(input.target)
    this.readDb()
    const { value, revision } = this.commit((scope) => claimNextReady(scope, key, actor))
    return { issue: value, revision }
  }

  async triage(q: IssueTriageQuery): Promise<IssueTriageResult> {
    const keys = await this.resolveProjectKeys(q.target)
    const db = this.readDb()
    return { items: triageItems(db, keys, this.now()), changedByAgents: changedByAgents(db, keys) }
  }

  async markTriageSeen(input: IssueTriageSeenInput): Promise<void> {
    const keys = await this.resolveProjectKeys(input.target)
    this.readDb()
    this.commit((scope) => markTriageSeen(scope, keys))
  }

  async undo(input: IssueUndoInput, actor: IssueActor): Promise<IssueMutationResult> {
    this.readDb()
    const { value, revision } = this.commit((scope) =>
      undoStatusChange(scope, input.activityId, actor)
    )
    return { issue: value, revision }
  }

  async summary(q: IssueSummaryQuery): Promise<IssueSummary> {
    const keys = await this.resolveProjectKeys(q.target)
    const db = this.readDb()
    return buildSummary(
      db,
      keys,
      this.now(),
      this.options.db.revision(),
      readLastConversion(this.options.db)
    )
  }

  async getSettings(projectKey: string): Promise<IssueProjectSettings> {
    const { key, identity } = await this.writableProject({ project: projectKey })
    const existing = readProject(this.readDb(), key)
    if (existing) {
      return settingsFor(existing)
    }
    return this.commit((scope) => settingsFor(ensureProject(scope, key, identity))).value
  }

  async setSettings(input: IssueSettingsInput, _actor: IssueActor): Promise<IssueProjectSettings> {
    const { key, identity } = await this.writableProject({ project: input.projectKey })
    return this.commit((scope) => {
      const project = ensureProject(scope, key, identity)
      return settingsFor(
        applySettings(scope, project, { prefix: input.prefix, staleDays: input.staleDays })
      )
    }).value
  }

  async listLabels(q: { target: IssueTarget }): Promise<IssueLabel[]> {
    const keys = await this.resolveProjectKeys(q.target)
    return listLabels(this.readDb(), keys)
  }

  async setLabel(input: IssueLabelSetInput): Promise<IssueLabel> {
    const { key, identity } = await this.writableProject(input.target)
    return this.commit((scope) => {
      ensureProject(scope, key, identity)
      return setLabelColor(scope, key, input.name, input.color)
    }).value
  }

  async listViews(q: { target: IssueTarget }): Promise<IssueSavedView[]> {
    const keys = await this.resolveProjectKeys(q.target)
    return listSavedViews(this.readDb(), keys)
  }

  async saveView(input: IssueViewSaveInput): Promise<IssueSavedView> {
    const { key, identity } = await this.writableProject(input.target)
    return this.commit((scope) => {
      ensureProject(scope, key, identity)
      return upsertSavedView(scope, key, {
        id: input.id,
        name: input.name,
        filter: input.filter
      })
    }).value
  }

  async deleteView(input: { id: string }): Promise<void> {
    this.readDb()
    this.commit((scope) => removeSavedView(scope, input.id))
  }

  async listDecisions(q: { target: IssueTarget }): Promise<DecisionRecord[]> {
    const keys = await this.resolveProjectKeys(q.target)
    return loadDecisionsForProjects(this.readDb(), keys)
  }

  async getDecision(ref: IssueRef): Promise<DecisionDetail> {
    const keys = await this.optionalKeys(ref.target)
    const db = this.readDb()
    const decision = requireDecision(db, findSubjectUid(db, ref.id, keys, 'decision'))
    return { decision, activity: readActivity(db, decision.uid, decision.id) }
  }

  async createDecision(
    input: DecisionCreateInput,
    actor: IssueActor
  ): Promise<DecisionMutationResult> {
    const { key, identity } = await this.writableProject(input.target)
    const { value, revision } = this.commit((scope) => {
      ensureProject(scope, key, identity)
      return requireDecision(scope.db, insertDecision(scope, key, input, actor))
    })
    return { decision: value, revision }
  }

  async updateDecision(
    input: DecisionUpdateInput,
    actor: IssueActor
  ): Promise<DecisionMutationResult> {
    const keys = await this.optionalKeys(input.target)
    this.readDb()
    const { value, revision } = this.commit((scope) => {
      const before = requireDecision(scope.db, findSubjectUid(scope.db, input.id, keys, 'decision'))
      patchDecision(scope, before, input, actor)
      return requireDecision(scope.db, before.uid)
    })
    return { decision: value, revision }
  }

  /** Copies ledger entries into Issues; safe to rerun because converted entries are recorded. */
  async convertLedgers(): Promise<LedgerConversionSummary> {
    const directory = this.options.ledgerDirectory
    if (!directory) {
      return emptyConversionSummary(this.now())
    }
    const catalog = await this.loadCatalog()
    this.readDb()
    return convertLedgers({
      directory,
      catalog,
      now: this.now(),
      write: (work) => this.commit(work).value,
      store: this.options.db
    })
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  private readDb(): Database.Database {
    if (this.openError) {
      throw this.openError
    }
    try {
      return this.options.db.connection()
    } catch (error) {
      this.openError = new IssuesError(
        'unavailable',
        `Issues store is unavailable: ${error instanceof Error ? error.message : String(error)}`
      )
      throw this.openError
    }
  }

  private commit<T>(work: (scope: IssueWriteScope) => T): IssueWriteOutcome<T> {
    this.readDb()
    const outcome = this.options.db.write(this.now(), work)
    if (outcome.projectKeys.length > 0) {
      const change = { projectKeys: outcome.projectKeys, revision: outcome.revision }
      for (const listener of this.listeners) {
        try {
          listener(change)
        } catch {
          // a failing listener must not turn a committed write into an error
        }
      }
    }
    return outcome
  }

  private async loadCatalog(): Promise<LedgerCatalog> {
    const catalog = await this.options.catalog()
    const db = this.readDb()
    const fingerprint = JSON.stringify(catalog.projects.map((p) => [p.id, p.sourceRepoIds]))
    if (fingerprint !== this.identityFingerprint && !this.options.db.isReadOnly()) {
      syncProjectIdentities(db, catalog, (work) => this.commit(work).value)
      this.identityFingerprint = fingerprint
    }
    return catalog
  }

  private async optionalKeys(target: IssueTarget | undefined): Promise<string[] | null> {
    return target ? this.resolveProjectKeys(target) : null
  }

  private async writableProject(
    target: IssueTarget
  ): Promise<{ key: string; identity: ProjectIdentity }> {
    const catalog = await this.loadCatalog()
    const key = resolveProjectKey(target, catalog, storedProjectKeys(this.readDb()))
    return { key, identity: this.requireIdentity(key, catalog) }
  }

  private requireIdentity(key: string, catalog: LedgerCatalog): ProjectIdentity {
    const live = projectIdentityFor(key, catalog)
    if (live) {
      return live
    }
    const stored = readProject(this.readDb(), key)
    if (stored) {
      return { displayName: key, sourceRepoIds: stored.sourceRepoIds }
    }
    throw new IssuesError('not_found', 'Project is not live')
  }

  private async mutateIssue(
    reference: string,
    target: IssueTarget | undefined,
    work: (scope: IssueWriteScope, issue: IssueRecord) => void,
    requireTargetMatch = false
  ): Promise<IssueMutationResult> {
    const keys = await this.optionalKeys(target)
    this.readDb()
    const { value, revision } = this.commit((scope) => {
      const issue = requireIssue(scope.db, findSubjectUid(scope.db, reference, keys, 'issue'))
      if (requireTargetMatch && keys && !keys.includes(issue.projectKey)) {
        throw new IssuesError('not_found', 'Issue is not in this project')
      }
      work(scope, issue)
      return requireIssue(scope.db, issue.uid)
    })
    return { issue: value, revision }
  }
}
