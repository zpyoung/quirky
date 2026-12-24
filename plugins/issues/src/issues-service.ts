import { IssuesError } from './issues-error'
import type {
  DecisionCreateInput,
  DecisionListInput,
  DecisionUpdateInput,
  IssueClaimInput,
  IssueCommentInput,
  IssueCreateInput,
  IssueLabelSetInput,
  IssueLinkInput,
  IssueListQuery,
  IssueRef,
  IssueRelateInput,
  IssueReleaseStartInput,
  IssueReserveStartInput,
  IssueSettingsInput,
  IssueStartWorkInput,
  IssueSummaryQuery,
  IssueTriageQuery,
  IssueTriageSeenInput,
  IssueUndoInput,
  IssueUpdateInput,
  IssueViewSaveInput
} from './issues-params'
import type {
  DecisionDetail,
  DecisionMutationResult,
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
  IssueTriageResult
} from './issue-types'
import type { DatabaseSync } from 'node:sqlite'
import type { ProjectCatalog } from './projects'
import type {
  IssueStore,
  IssueWriteOrigin,
  IssueWriteOutcome,
  IssueWriteScope
} from './issue-store'
import {
  type IssueTarget,
  projectIdentityFor,
  resolveProjectKey,
  resolveProjectKeys
} from './issue-project-resolution'
import {
  claimNextReady,
  releaseIssueStart,
  reserveIssueStart,
  startWorkOnIssue,
  type DroppedWorkflowRun
} from './issues-claim'
import { createIssue } from './issues-create'
import { findDuplicateMatches } from './issues-duplicates'
import { isIssueClosed } from './issue-types'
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
import { parseLocationInput, touchIssueRow } from './issues-writes'
export type IssuesServiceOptions = {
  db: IssueStore
  catalog: () => ProjectCatalog | Promise<ProjectCatalog>
  approved: () => ReadonlySet<string>
  now?: () => number
}

export type IssuesChange = { projectKeys: string[]; revision: number }

/** Electron-free owner of every Issues read and write; one SQLite transaction per mutation. */
export class IssuesService {
  private readonly listeners = new Set<(change: IssuesChange) => void>()
  private openError: IssuesError | null = null
  private identityFingerprint: string | null = null

  constructor(private readonly options: IssuesServiceOptions) {
    options.db.setProjectGrants(options.approved)
  }

  onChange(listener: (change: IssuesChange) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  async resolveProjectKey(target: IssueTarget): Promise<string> {
    const catalog = await this.loadCatalog()
    const key = resolveProjectKey(target, catalog, storedProjectKeys(this.readDb()))
    this.requireApproved(key)
    return key
  }

  async resolveProjectKeys(target: IssueTarget): Promise<string[]> {
    const catalog = await this.loadCatalog()
    const keys = resolveProjectKeys(target, catalog, storedProjectKeys(this.readDb()))
    return keys.filter((key) => this.options.approved().has(key))
  }

  /** Remaps rows under dead project keys; call at startup and when the catalog changes. */
  async syncProjectIdentities(): Promise<void> {
    await this.loadCatalog()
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
    return { issue, activity: readActivity(db, issue.uid, issue.id) }
  }

  /** Previews the same matches as filing, without saving an issue or consuming its number. */
  async similar(input: Pick<IssueCreateInput, 'target' | 'title' | 'location'>) {
    const key = await this.resolveProjectKey(input.target)
    const location = input.location ? parseLocationInput(input.location) : null
    return {
      matches: findDuplicateMatches(
        this.readDb(),
        key,
        { title: input.title.trim(), location },
        this.now()
      ).map((issue) => ({ issue, possibleRegression: isIssueClosed(issue.status) }))
    }
  }

  async create(
    input: IssueCreateInput,
    actor: IssueActor,
    validate?: (projectKey: string, revision: number) => void
  ): Promise<IssueCreateResult> {
    const { key, identity } = await this.writableProject(input.target)
    return this.commit((scope) => {
      validate?.(key, this.options.db.revision())
      return createIssue(scope, key, identity, input, actor)
    }).value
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
    const keysByInput: string[][] = []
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
    return (await this.startWorkReporting(input, actor)).result
  }

  /** `startWork`, also reporting the workflow runs the start dropped so their approval cards can go. */
  async startWorkReporting(
    input: IssueStartWorkInput,
    actor: IssueActor
  ): Promise<{ result: IssueMutationResult; dropped: DroppedWorkflowRun[] }> {
    const dropped: DroppedWorkflowRun[] = []
    const result = await this.mutateIssue(input.id, input.target, (scope, issue) => {
      dropped.push(...startWorkOnIssue(scope, issue, input, actor))
    })
    return { result, dropped }
  }

  /**
   * Takes the issue for a person about to launch work, so no workflow can launch it meanwhile.
   * A workflow run that has not launched is dropped, and one that has refuses the start.
   */
  async reserveStart(
    input: IssueReserveStartInput,
    actor: IssueActor
  ): Promise<{ reservationId: string; expiresAt: number; dropped: DroppedWorkflowRun[] }> {
    const keys = await this.optionalKeys(input.target)
    this.readDb()
    return this.commit((scope) => {
      const issue = requireIssue(scope.db, findSubjectUid(scope.db, input.id, keys, 'issue'))
      return reserveIssueStart(scope, issue, actor)
    }).value
  }

  /** Gives a reservation back after the launch it was taken for failed; an unknown id is ignored. */
  async releaseStart(input: IssueReleaseStartInput): Promise<void> {
    this.readDb()
    this.commit((scope) => {
      const row = scope.db
        .prepare(`SELECT project_key FROM issue_work_reservations r JOIN issues i ON i.uid=r.issue_uid
        WHERE holder='manual' AND holder_ref=?`)
        .get(input.reservationId)
      if (row) {
        this.requireApproved(String(row.project_key))
        releaseIssueStart(scope, input.reservationId)
      }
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
    const { value, revision } = this.commit((scope) => {
      const row = scope.db
        .prepare(
          'SELECT project_key FROM activity a JOIN issues i ON a.subject_uid=i.uid WHERE a.id=?'
        )
        .get(input.activityId)
      if (!row || !this.options.approved().has(String(row.project_key))) {
        throw new IssuesError('not_found', 'Activity not available')
      }
      return undoStatusChange(scope, input.activityId, actor)
    })
    return { issue: value, revision }
  }

  async summary(q: IssueSummaryQuery): Promise<IssueSummary> {
    const keys = await this.resolveProjectKeys(q.target)
    const db = this.readDb()
    return buildSummary(db, keys, this.now(), this.options.db.revision())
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
    this.commit((scope) => {
      const row = scope.db.prepare('SELECT project_key FROM saved_views WHERE id=?').get(input.id)
      if (row) {
        this.requireApproved(String(row.project_key))
      }
      removeSavedView(scope, input.id)
    })
  }

  async listDecisions(q: DecisionListInput) {
    const keys = await this.resolveProjectKeys(q.target)
    return loadDecisionsForProjects(this.readDb(), keys, q)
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

  /**
   * Runs workflow-engine work in one issue transaction with change notification. The workflow
   * origin keeps these writes from counting as outside touches and from matching workflows.
   */
  writeForWorkflow<T>(
    origin: Extract<IssueWriteOrigin, { kind: 'workflow' }>,
    work: (scope: IssueWriteScope) => T
  ): IssueWriteOutcome<T> {
    return this.commit(work, origin)
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  private readDb(): DatabaseSync {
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

  private commit<T>(
    work: (scope: IssueWriteScope) => T,
    origin?: IssueWriteOrigin
  ): IssueWriteOutcome<T> {
    this.readDb()
    const outcome = this.options.db.write(
      this.now(),
      (scope) => {
        const guarded = {
          ...scope,
          touch: (key: string) => {
            this.requireApproved(key)
            scope.touch(key)
          }
        }
        return work(guarded)
      },
      origin
    )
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

  private async loadCatalog(): Promise<ProjectCatalog> {
    const catalog = await this.options.catalog()
    const db = this.readDb()
    const fingerprint = JSON.stringify(catalog.projects.map((p) => [p.id, p.sourceRepoIds]))
    if (fingerprint !== this.identityFingerprint) {
      syncProjectIdentities(db, catalog, (work) => this.options.db.write(this.now(), work).value)
      this.identityFingerprint = fingerprint
    }
    return catalog
  }

  approvedKeys(): string[] {
    return [...this.options.approved()]
  }

  private requireApproved(key: string): void {
    if (!this.options.approved().has(key)) {
      throw new IssuesError('not_found', 'Project not available')
    }
  }

  private async optionalKeys(target: IssueTarget | undefined): Promise<string[]> {
    const candidates = target ? await this.resolveProjectKeys(target) : [...this.options.approved()]
    return candidates.filter((key) => this.options.approved().has(key))
  }

  private async writableProject(
    target: IssueTarget
  ): Promise<{ key: string; identity: ProjectIdentity }> {
    const catalog = await this.loadCatalog()
    const key = resolveProjectKey(target, catalog, storedProjectKeys(this.readDb()))
    this.requireApproved(key)
    return { key, identity: this.requireIdentity(key, catalog) }
  }

  private requireIdentity(key: string, catalog: ProjectCatalog): ProjectIdentity {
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
    work: (scope: IssueWriteScope, issue: IssueRecord) => void
  ): Promise<IssueMutationResult> {
    const keys = await this.optionalKeys(target)
    this.readDb()
    const { value, revision } = this.commit((scope) => {
      const issue = requireIssue(scope.db, findSubjectUid(scope.db, reference, keys, 'issue'))
      work(scope, issue)
      return requireIssue(scope.db, issue.uid)
    })
    return { issue: value, revision }
  }
}
