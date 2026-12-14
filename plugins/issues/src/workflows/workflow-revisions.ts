import { parse as parseYaml } from 'yaml'
import { IssuesError } from '../issues-error'
import type { IssueActor } from '../issue-types'
import type { SaveWorkflowResult, WorkflowDetail } from './workflow-run-types'
import type { WorkflowDefinition } from './workflow-types'
import { validateWorkflow, type WorkflowValidationContext } from './workflow-validation'
import { locateWorkflowProblems, parseWorkflowYaml } from './workflow-yaml'
import type { IssueWriteScope } from '../issue-store'
import { readNumber } from '../issues-row-mapping'
import { readProject } from '../issues-projects'
import {
  readDefinition,
  readWorkflow,
  readWorkflowBySlug,
  requireWorkflow,
  type WorkflowRow
} from './workflow-definitions'
import {
  SYSTEM_ORIGIN,
  newId,
  sha256,
  writeTx,
  type EngineContext,
  type TxEffects
} from './workflow-engine-context'
import { clearHold, runIdsHolding } from './workflow-holds'
import {
  CallerNotAllowedError,
  isIssuedReviewer,
  type HumanReviewer
} from './workflow-human-reviewer'
import { readRun } from './workflow-run-rows'
import {
  buildWorkflowDetail,
  newestRevision,
  proposedRevision,
  readRevision
} from './workflow-detail-views'
import {
  archiveListed,
  conflict,
  describeActor,
  rejectProposal,
  reorderListed,
  restoreListed,
  slugFromName,
  workflowEvent
} from './workflow-revision-support'

export type RevisionSource = 'editor' | 'cli' | 'file' | 'template'

export type WorkflowChange = {
  kind: 'created' | 'live' | 'archived' | 'restored'
  workflowUid: string
  projectKey: string
}

export type RevisionsDeps = {
  ctx: EngineContext
  /** What validation needs to know about the project; supplied by the host that owns the library. */
  validationContext(projectKey: string): WorkflowValidationContext
}

type Saved =
  | { uid: string; status: 'saved' }
  | { uid: string; status: 'proposed'; proposedRev: number }

/** The `id` the file declares, which must equal its slug; null when it declares none. */
export function declaredId(yaml: string): string | null {
  try {
    const raw: unknown = parseYaml(yaml)
    return typeof raw === 'object' && raw !== null && 'id' in raw && typeof raw.id === 'string'
      ? raw.id
      : null
  } catch {
    return null
  }
}

/**
 * The revision rows of workflows: saving, the review rule, enabling, ordering, archiving and
 * restoring. Only a `live` revision is ever matched, and a run keeps reading its own revision.
 */
export class WorkflowRevisions {
  private readonly listeners = new Set<(change: WorkflowChange) => void>()

  constructor(private readonly deps: RevisionsDeps) {}

  /** Called after commit whenever a workflow's live text, existence or archive state changes. */
  onChange(listener: (change: WorkflowChange) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private get ctx(): EngineContext {
    return this.deps.ctx
  }

  private emit(fx: TxEffects, change: WorkflowChange): void {
    fx.add(() => {
      for (const listener of this.listeners) {
        listener(change)
      }
    })
  }

  detail(workflowUid: string): WorkflowDetail {
    return buildWorkflowDetail(this.ctx.store.connection(), workflowUid, this.ctx.now())
  }

  private parseAndValidate(projectKey: string, slug: string, yaml: string): WorkflowDefinition {
    const parsed = parseWorkflowYaml(slug, yaml)
    const problems = [...parsed.problems]
    if (parsed.definition) {
      problems.push(...validateWorkflow(parsed.definition, this.deps.validationContext(projectKey)))
    }
    if (!parsed.definition || problems.length > 0) {
      throw new IssuesError('invalid_argument', 'The workflow has problems', {
        problems: locateWorkflowProblems(yaml, problems)
      })
    }
    return parsed.definition
  }

  private slugFor(projectKey: string, yaml: string): string {
    const draft = parseWorkflowYaml('draft', yaml).definition
    const base = slugFromName(draft?.name ?? '')
    const db = this.ctx.store.connection()
    let slug = base
    for (let suffix = 2; readWorkflowBySlug(db, projectKey, slug); suffix += 1) {
      slug = `${base}-${suffix}`
    }
    return slug
  }

  private insertRevision(
    scope: IssueWriteScope,
    input: {
      uid: string
      rev: number
      status: 'live' | 'proposed'
      yaml: string
      definition: WorkflowDefinition
      source: RevisionSource
      author: IssueActor
      proposesEnable: boolean
    }
  ): void {
    scope.db
      .prepare(
        `INSERT INTO workflow_revisions (workflow_uid, rev, status, yaml, definition_json, content_hash,
           source, author_json, proposes_enable, created_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.uid,
        input.rev,
        input.status,
        input.yaml,
        JSON.stringify(input.definition),
        sha256(input.yaml),
        input.source,
        JSON.stringify(input.author),
        input.proposesEnable ? 1 : 0,
        scope.now,
        input.status === 'live' ? scope.now : null
      )
  }

  private goLive(scope: IssueWriteScope, workflow: WorkflowRow, rev: number): void {
    const next = readDefinition(scope.db, workflow.uid, rev)
    const previous =
      workflow.liveRev === null ? null : readDefinition(scope.db, workflow.uid, workflow.liveRev)
    const triggerChanged =
      !previous || JSON.stringify(previous.trigger) !== JSON.stringify(next.trigger)
    scope.db
      .prepare(
        "UPDATE workflow_revisions SET status = 'superseded' WHERE workflow_uid = ? AND status = 'live' AND rev != ?"
      )
      .run(workflow.uid, rev)
    scope.db
      .prepare(
        "UPDATE workflow_revisions SET status = 'live', decided_at = COALESCE(decided_at, ?) WHERE workflow_uid = ? AND rev = ?"
      )
      .run(scope.now, workflow.uid, rev)
    scope.db
      .prepare(
        `UPDATE workflows SET live_rev = ?, updated_at = ?,
           armed_at = CASE WHEN ? = 1 AND enabled = 1 THEN ? ELSE armed_at END
         WHERE uid = ?`
      )
      .run(rev, scope.now, triggerChanged ? 1 : 0, scope.now, workflow.uid)
    scope.touch(workflow.projectKey)
  }

  private enable(scope: IssueWriteScope, workflow: WorkflowRow, actor: IssueActor): void {
    scope.db
      .prepare(
        `UPDATE workflows SET enabled = 1, armed_at = ?, consecutive_failures = 0, paused_reason = NULL,
           updated_at = ? WHERE uid = ?`
      )
      .run(scope.now, scope.now, workflow.uid)
    for (const runId of runIdsHolding(scope.db, 'workflow-paused')) {
      const run = readRun(scope.db, runId)
      if (run && run.workflowUid === workflow.uid) {
        clearHold(scope, run, 'workflow-paused', actor, 'The workflow was turned back on')
      }
    }
    scope.touch(workflow.projectKey)
  }

  private propose(
    scope: IssueWriteScope,
    fx: TxEffects,
    workflow: WorkflowRow,
    input: {
      yaml: string
      definition: WorkflowDefinition
      source: RevisionSource
      proposesEnable: boolean
    },
    actor: IssueActor
  ): number {
    const hash = sha256(input.yaml)
    const open = proposedRevision(scope.db, workflow.uid)
    if (open?.contentHash === hash && open.proposesEnable === input.proposesEnable) {
      return open.rev
    }
    rejectProposal(scope, fx, workflow, 'replaced', 'superseded')
    const rev = (newestRevision(scope.db, workflow.uid)?.rev ?? 0) + 1
    this.insertRevision(scope, {
      uid: workflow.uid,
      rev,
      status: 'proposed',
      author: actor,
      ...input
    })
    workflowEvent(
      scope,
      workflow,
      'revision-proposed',
      actor,
      `Rev ${rev} of ${input.definition.name} proposed by ${describeActor(actor)}`
    )
    const projectLabel = readProject(scope.db, workflow.projectKey)?.prefix ?? workflow.projectKey
    fx.attention((port) =>
      port.request({
        subject: { kind: 'revision', workflowUid: workflow.uid, rev, contentHash: hash },
        title: `Rev ${rev} of ${input.definition.name}`,
        text: `${describeActor(actor)} proposed a change to ${input.definition.name}${input.proposesEnable ? ' and turning it on' : ''}`,
        projectLabel,
        issueId: null
      })
    )
    scope.touch(workflow.projectKey)
    return rev
  }

  private saved(uid: string, proposedRev: number | null): SaveWorkflowResult {
    const workflow = this.detail(uid)
    return proposedRev === null
      ? { status: 'saved', workflow }
      : { status: 'proposed', workflow, proposedRev }
  }

  /**
   * Saves workflow text as a revision. A person's save, or an agent's save to a disabled
   * workflow, goes live at once; an agent's save to an enabled workflow waits as a proposal.
   */
  saveWorkflow(
    input: {
      projectKey: string
      slug: string | null
      yaml: string
      ifRevision?: number
      source: RevisionSource
      byUser: boolean
    },
    actor: IssueActor
  ): SaveWorkflowResult {
    const slug = input.slug ?? declaredId(input.yaml) ?? this.slugFor(input.projectKey, input.yaml)
    const definition = this.parseAndValidate(input.projectKey, slug, input.yaml)
    const saved = writeTx(this.ctx, SYSTEM_ORIGIN, (scope, fx): Saved => {
      const existing = readWorkflowBySlug(scope.db, input.projectKey, slug)
      if (!existing && input.ifRevision !== undefined && input.ifRevision !== 0) {
        throw conflict('The workflow changed since you opened it', 'stale_revision')
      }
      if (!existing) {
        return this.create(scope, fx, input, slug, definition, actor)
      }
      return this.edit(scope, fx, existing, input, definition, actor)
    })
    return this.saved(saved.uid, saved.status === 'proposed' ? saved.proposedRev : null)
  }

  private create(
    scope: IssueWriteScope,
    fx: TxEffects,
    input: { projectKey: string; yaml: string; source: RevisionSource },
    slug: string,
    definition: WorkflowDefinition,
    actor: IssueActor
  ): Saved {
    const uid = newId('wf')
    const row = scope.db
      .prepare(
        'SELECT COALESCE(MAX(position), 0) + 1 AS next FROM workflows WHERE project_key = ? AND archived_at IS NULL'
      )
      .get(input.projectKey)
    scope.db
      .prepare(
        `INSERT INTO workflows (uid, project_key, slug, position, enabled, live_rev, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, 1, ?, ?)`
      )
      .run(uid, input.projectKey, slug, row ? readNumber(row, 'next') : 1, scope.now, scope.now)
    this.insertRevision(scope, {
      uid,
      rev: 1,
      status: 'live',
      yaml: input.yaml,
      definition,
      source: input.source,
      author: actor,
      proposesEnable: false
    })
    scope.touch(input.projectKey)
    this.emit(fx, { kind: 'created', workflowUid: uid, projectKey: input.projectKey })
    return { uid, status: 'saved' }
  }

  private edit(
    scope: IssueWriteScope,
    fx: TxEffects,
    workflow: WorkflowRow,
    input: { yaml: string; ifRevision?: number; source: RevisionSource; byUser: boolean },
    definition: WorkflowDefinition,
    actor: IssueActor
  ): Saved {
    if (workflow.archivedAt !== null) {
      throw new IssuesError('invalid_argument', 'An archived workflow cannot be edited')
    }
    const proposal = proposedRevision(scope.db, workflow.uid)
    if (
      input.ifRevision !== undefined &&
      input.ifRevision !== (proposal?.rev ?? workflow.liveRev)
    ) {
      throw conflict('The workflow changed since you opened it', 'stale_revision')
    }
    const live =
      workflow.liveRev === null ? null : readRevision(scope.db, workflow.uid, workflow.liveRev)
    const hash = sha256(input.yaml)
    if (live?.contentHash === hash && !proposal) {
      return { uid: workflow.uid, status: 'saved' }
    }
    if (!input.byUser && workflow.enabled) {
      const proposedRev = this.propose(
        scope,
        fx,
        workflow,
        { ...input, definition, proposesEnable: false },
        actor
      )
      return { uid: workflow.uid, status: 'proposed', proposedRev }
    }
    rejectProposal(scope, fx, workflow, 'replaced', 'superseded')
    const rev = (newestRevision(scope.db, workflow.uid)?.rev ?? 0) + 1
    this.insertRevision(scope, {
      uid: workflow.uid,
      rev,
      status: 'live',
      yaml: input.yaml,
      definition,
      source: input.source,
      author: actor,
      proposesEnable: false
    })
    this.goLive(scope, workflow, rev)
    this.emit(fx, { kind: 'live', workflowUid: workflow.uid, projectKey: workflow.projectKey })
    return { uid: workflow.uid, status: 'saved' }
  }

  /**
   * Turns a workflow on or off. A person turns it on at once; an agent's request to turn it on
   * becomes a proposal. Turning it off always takes effect at once.
   */
  setEnabled(
    input: { workflowUid: string; enabled: boolean; byUser: boolean },
    actor: IssueActor
  ): SaveWorkflowResult {
    const proposedRev = writeTx(this.ctx, SYSTEM_ORIGIN, (scope, fx): number | null => {
      const workflow = requireWorkflow(scope.db, input.workflowUid)
      if (workflow.archivedAt !== null || workflow.liveRev === null) {
        throw new IssuesError('invalid_argument', 'This workflow cannot be turned on or off')
      }
      if (!input.enabled) {
        scope.db
          .prepare('UPDATE workflows SET enabled = 0, updated_at = ? WHERE uid = ?')
          .run(scope.now, workflow.uid)
        scope.touch(workflow.projectKey)
        return null
      }
      if (workflow.enabled && workflow.pausedReason === null) {
        return null
      }
      if (input.byUser) {
        this.enable(scope, workflow, actor)
        return null
      }
      const candidate =
        proposedRevision(scope.db, workflow.uid) ??
        readRevision(scope.db, workflow.uid, workflow.liveRev)
      if (!candidate) {
        throw new IssuesError('not_found', 'Workflow has no revisions')
      }
      return this.propose(
        scope,
        fx,
        workflow,
        {
          yaml: candidate.yaml,
          definition: readDefinition(scope.db, workflow.uid, candidate.rev),
          source: 'cli',
          proposesEnable: true
        },
        actor
      )
    })
    return this.saved(input.workflowUid, proposedRev)
  }

  /**
   * A person's decision on the proposed revision they were shown. `contentHash` must still be
   * the proposal's, so a reviewer can only accept the text they saw.
   */
  reviewRevision(
    input: { workflowUid: string; rev: number; contentHash: string; decision: 'accept' | 'reject' },
    reviewer: HumanReviewer
  ): WorkflowDetail {
    if (!isIssuedReviewer(reviewer)) {
      throw new CallerNotAllowedError()
    }
    writeTx(this.ctx, SYSTEM_ORIGIN, (scope, fx) => {
      const workflow = requireWorkflow(scope.db, input.workflowUid)
      const proposal = readRevision(scope.db, workflow.uid, input.rev)
      if (
        !proposal ||
        proposal.status !== 'proposed' ||
        proposal.contentHash !== input.contentHash
      ) {
        throw conflict('This proposal changed since you opened it', 'proposal_changed')
      }
      const name = readDefinition(scope.db, workflow.uid, proposal.rev).name
      const subject = {
        kind: 'revision' as const,
        workflowUid: workflow.uid,
        rev: proposal.rev,
        contentHash: proposal.contentHash
      }
      const proposedBy = `Rev ${proposal.rev} of ${name} proposed by ${describeActor(proposal.author)}`
      if (input.decision === 'reject') {
        scope.db
          .prepare(
            "UPDATE workflow_revisions SET status = 'rejected', decided_at = ?, decided_by_json = ? WHERE workflow_uid = ? AND rev = ?"
          )
          .run(scope.now, JSON.stringify(reviewer.actor), workflow.uid, proposal.rev)
        workflowEvent(
          scope,
          workflow,
          'revision-rejected',
          reviewer.actor,
          `${proposedBy}, rejected by you`
        )
        fx.attention((port) => port.resolve(subject, 'dismissed'))
        scope.touch(workflow.projectKey)
        return
      }
      scope.db
        .prepare(
          'UPDATE workflow_revisions SET decided_by_json = ? WHERE workflow_uid = ? AND rev = ?'
        )
        .run(JSON.stringify(reviewer.actor), workflow.uid, proposal.rev)
      this.goLive(scope, workflow, proposal.rev)
      if (proposal.proposesEnable) {
        this.enable(scope, readWorkflow(scope.db, workflow.uid) ?? workflow, reviewer.actor)
      }
      workflowEvent(
        scope,
        workflow,
        'revision-accepted',
        reviewer.actor,
        `${proposedBy}, accepted by you`
      )
      fx.attention((port) => port.resolve(subject, 'approved'))
      this.emit(fx, { kind: 'live', workflowUid: workflow.uid, projectKey: workflow.projectKey })
    })
    return this.detail(input.workflowUid)
  }

  /** Puts the named workflows first in that order; any others keep their relative order after them. */
  reorder(input: { projectKey: string; slugs: string[] }, _actor: IssueActor): void {
    writeTx(this.ctx, SYSTEM_ORIGIN, (scope) => reorderListed(scope, input.projectKey, input.slugs))
  }

  /**
   * Archives a workflow: it stops matching and leaves the list. Restoring puts it back after the
   * workflow it was listed under, disabled. Runs in flight finish on their pinned revision.
   */
  setArchived(
    input: { workflowUid: string; archived: boolean; byUser: boolean },
    actor: IssueActor
  ): SaveWorkflowResult {
    requireWorkflow(this.ctx.store.connection(), input.workflowUid)
    writeTx(this.ctx, SYSTEM_ORIGIN, (scope, fx) => {
      const workflow = requireWorkflow(scope.db, input.workflowUid)
      const name = readDefinition(scope.db, workflow.uid, workflow.liveRev ?? 1).name
      if (input.archived && workflow.archivedAt === null) {
        archiveListed(scope, fx, workflow, name, actor)
        this.emit(fx, {
          kind: 'archived',
          workflowUid: workflow.uid,
          projectKey: workflow.projectKey
        })
      } else if (!input.archived && workflow.archivedAt !== null) {
        restoreListed(scope, workflow, name, actor)
        this.emit(fx, {
          kind: 'restored',
          workflowUid: workflow.uid,
          projectKey: workflow.projectKey
        })
      }
    })
    return this.saved(input.workflowUid, null)
  }

  /** The workflow's live text, for the file store to write. */
  liveYaml(workflowUid: string): string | null {
    const db = this.ctx.store.connection()
    const workflow = readWorkflow(db, workflowUid)
    const live = workflow?.liveRev ? readRevision(db, workflowUid, workflow.liveRev) : null
    return live?.yaml ?? null
  }
}
