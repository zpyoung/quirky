import {
  ownershipClaims,
  ownershipEvidence,
  ownershipFinding,
  ownershipFindings,
  type OwnershipTask
} from '../../shared/fork-heimdall-objective/ownership-assessment'
import type {
  ObjectiveOwnershipReview,
  OwnershipAssessment,
  OwnershipFinding,
  OwnershipTarget
} from '../../shared/fork-heimdall-objective/ownership-review-types'
import type { ObjectiveEnrollmentPayload } from '../../shared/fork-heimdall-objective/contract-types'
import { activeObjectiveRevision } from '../../shared/fork-heimdall-objective/decision-context'
import type {
  ObjectiveProjection,
  ObjectiveWorld
} from '../../shared/fork-heimdall-objective/detail-types'
import type { ObjectivePlan } from '../../shared/fork-heimdall-objective/plan-schema'
import { requirementProofHolds } from '../../shared/fork-heimdall-objective/requirement-verification'
import { applyRevisionAmendmentPatch } from '../../shared/fork-heimdall-objective/revision-amendment'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import type { ObjectiveWorkspaceTarget } from './content-identity'
import { objectiveResultDigest } from './execution-context'
import type { ObjectiveStore } from './objective-store'
import type { OwnershipBase, StoredOwnershipDeclaration } from './objective-store-ownership'
import { observeObjectiveWorkspaceChanges } from './observed-workspace-changes'
import {
  ensureOwnershipBase,
  ownershipBaselineFingerprint,
  usableOwnershipMap
} from './ownership-base'
import {
  lookupObjectiveOwnership,
  type OwnershipLookupResult,
  type OwnershipProvider
} from './ownership-lookup'
import { readOwnershipReviewSettings } from './ownership-review-mode'

/** How long one answer, or one failure to answer, stands before the owner is asked again. */
const LOOKUP_REUSE_MS = 60_000

type ReviewScope = {
  enrollment: WatcherEnrollment
  contract: ObjectiveEnrollmentPayload
  target: ObjectiveWorkspaceTarget
  projection: ObjectiveProjection
  contentIdentity: string
  requirements: ObjectiveWorld['requirements']
}
type Subject = {
  target: OwnershipTarget
  tasks: readonly OwnershipTask[]
  declared: StoredOwnershipDeclaration | null
  changedPaths: readonly string[] | null
  extra: readonly OwnershipFinding[]
}
type CachedLookup = { key: string; atMs: number; result: OwnershipLookupResult }

const NOTHING_TO_LOOK_UP: OwnershipLookupResult = {
  answer: null,
  basis: null,
  source: 'none',
  references: [],
  providerProblem: null
}

/** False while a review of this content is still due; no landing comes before that. */
function reviewedOnlyByWriters(
  { contract, projection, contentIdentity, requirements }: ReviewScope,
  revisionId: string
): boolean {
  const writers = new Set(projection.nodes.map(({ dispatchId }) => dispatchId))
  const approvals = projection.verdicts.filter(
    (verdict) =>
      verdict.revisionId === revisionId &&
      verdict.role === 'reviewer' &&
      verdict.verdict === 'approve' &&
      verdict.contentIdentity === contentIdentity
  )
  if (approvals.length === 0) {
    return contract.tier === 'express' && requirementProofHolds(requirements)
  }
  return approvals.every(
    ({ synthesizedByOwner, dispatchId }) => synthesizedByOwner === true || writers.has(dispatchId)
  )
}

/** Reads, looks up and records. It never starts, stops or approves anything. */
export class ObjectiveOwnershipReviewer {
  private readonly lookups = new Map<string, Map<string, CachedLookup>>()
  private readonly diffs = new Map<
    string,
    {
      contentIdentity: string
      result: Awaited<ReturnType<typeof observeObjectiveWorkspaceChanges>>
    }
  >()

  constructor(
    private readonly objectiveStore: ObjectiveStore,
    private readonly provider: OwnershipProvider
  ) {}

  forget(watcherId: string): void {
    this.diffs.delete(watcherId)
    this.lookups.delete(watcherId)
  }

  /** Undefined while off, so the world, the decisions and the prompts are what they always were. */
  async review(scope: ReviewScope): Promise<ObjectiveOwnershipReview | undefined> {
    const { watcherId } = scope.enrollment
    const { mode, mapPath, problem } = readOwnershipReviewSettings(
      this.objectiveStore.databasePath(),
      scope.enrollment
    )
    if (mode === 'off') {
      this.forget(watcherId)
      return problem === null
        ? undefined
        : { mode, problem, targets: [], history: [], decisions: [] }
    }
    const { ownership } = this.objectiveStore
    try {
      let base: OwnershipBase | null = null
      try {
        base = await ensureOwnershipBase({
          objectiveStore: this.objectiveStore,
          watcherId,
          target: scope.target,
          mapPath
        })
      } catch {
        // Without a starting point every answer below is "unknown", which an enforced run asks about.
      }
      const history = ownership.history(watcherId)
      const reliedOnProvider = history.some(({ source }) => source === 'provider')
      const subjects = await this.subjects(scope, base)
      const known = this.lookups.get(watcherId)
      const lookups = new Map(
        subjects.flatMap(({ target: { kind, id } }) => {
          const cached = known?.get(`${kind}:${id}`)
          return cached ? [[`${kind}:${id}`, cached]] : []
        })
      )
      this.lookups.set(watcherId, lookups)
      const targets: OwnershipAssessment[] = []
      for (const subject of subjects) {
        targets.push(await this.assess(scope, base, subject, reliedOnProvider, lookups))
      }
      return {
        mode,
        problem,
        targets,
        history: ownership.isReadOnly() ? targets : ownership.history(watcherId),
        decisions: ownership.decisions(watcherId)
      }
    } catch (error) {
      return {
        mode,
        problem: `Ownership review failed: ${error instanceof Error ? error.message.slice(0, 500) : 'unknown error'}`,
        targets: [],
        history: [],
        decisions: []
      }
    }
  }

  private async subjects(scope: ReviewScope, base: OwnershipBase | null): Promise<Subject[]> {
    const { projection } = scope
    const { watcherId } = scope.enrollment
    const { ownership } = this.objectiveStore
    const active = activeObjectiveRevision({ plan: projection })
    const draft = projection.revisions
      .filter(({ status }) => status === 'draft')
      .sort((left, right) => right.number - left.number)[0]
    const subjects: Subject[] = []
    for (const revision of [active, draft]) {
      const tasks = revision && this.objectiveStore.getPlan(revision.id)
      if (revision && tasks) {
        subjects.push({
          target: { kind: 'revision', id: revision.id },
          tasks,
          declared: ownership.declaration(watcherId, revision.id),
          changedPaths: null,
          extra: []
        })
      }
    }
    for (const patch of this.objectiveStore.listPlanPatches(watcherId)) {
      const plan = patch.status === 'pending' && this.objectiveStore.getPlan(patch.revisionId)
      const applied =
        plan &&
        applyRevisionAmendmentPatch(plan, {
          digest: patch.digest,
          attestation: 'ownership-review',
          ...patch.report.repair
        })
      if (applied) {
        subjects.push({
          target: { kind: 'patch', id: patch.id },
          // One that no longer fits changes nothing: applying it is what rejects it.
          tasks: applied.ok ? applied.plan : [],
          declared: applied.ok
            ? ownership.declaration(watcherId, patch.revisionId, patch.id)
            : { declaration: { version: 1, changes: [] }, problem: null },
          changedPaths: null,
          extra: []
        })
      }
    }
    const plan = active && this.objectiveStore.getPlan(active.id)
    const nodes = projection.nodes.filter(({ revisionId }) => revisionId === active?.id)
    const isBuilt =
      nodes.length > 0 && nodes.every(({ state }) => state === 'succeeded' || state === 'replanned')
    if (active && plan && isBuilt) {
      subjects.push(await this.builtSubject(scope, base, active.id, plan))
    }
    return subjects
  }

  /** The finished work against the plan, with every file the objective really changed. */
  private async builtSubject(
    scope: ReviewScope,
    base: OwnershipBase | null,
    revisionId: string,
    tasks: ObjectivePlan
  ): Promise<Subject> {
    const { watcherId } = scope.enrollment
    const { contentIdentity } = scope
    let seen = this.diffs.get(watcherId)
    if (seen?.contentIdentity !== contentIdentity) {
      seen = {
        contentIdentity,
        result: await observeObjectiveWorkspaceChanges(
          scope.target,
          ownershipBaselineFingerprint(watcherId)
        )
      }
      if (seen.result.ok) {
        this.diffs.set(watcherId, seen)
      }
    }
    const subject = {
      target: { kind: 'diff', id: contentIdentity },
      tasks,
      declared: this.objectiveStore.ownership.declaration(watcherId, revisionId)
    } as const
    if (!seen.result.ok) {
      return {
        ...subject,
        changedPaths: [],
        extra: [
          ownershipFinding(
            'ownership-unknown',
            `The finished work can't be compared with its starting point: ${seen.result.reason}.`,
            { subject: contentIdentity }
          )
        ]
      }
    }
    const changedPaths = seen.result.paths
    const evidence = new Set([base?.mapPath, ...Object.keys(base?.files ?? {})])
    const remap = changedPaths.filter((path) => evidence.has(path))
    const writers = usableOwnershipMap(base)?.mechanisms.flatMap(({ authority }) =>
      authority.modules.map(({ path }) => path)
    )
    const written = changedPaths.filter((path) => writers?.includes(path))
    return {
      ...subject,
      changedPaths,
      extra: [
        ...(remap.length > 0
          ? [
              ownershipFinding(
                'mapping-changed',
                'Review the mapping again after this lands. This diff was judged by the mapping it started from.',
                { paths: remap }
              )
            ]
          : []),
        ...(written.length > 0 && reviewedOnlyByWriters(scope, revisionId)
          ? [
              ownershipFinding(
                'unreviewed-writer',
                'A shared writer changed and nobody but its author reviewed it.',
                { paths: written, subject: contentIdentity }
              )
            ]
          : [])
      ]
    }
  }

  private async assess(
    scope: ReviewScope,
    base: OwnershipBase | null,
    { target, tasks, declared, changedPaths, extra }: Subject,
    reliedOnProvider: boolean,
    lookups: Map<string, CachedLookup>
  ): Promise<OwnershipAssessment> {
    const { enrollment } = scope
    const now = this.objectiveStore.ownership.now()
    const started = performance.now()
    const claims = ownershipClaims({
      tasks,
      declaration: declared?.declaration ?? null,
      changedPaths
    })
    const changes = claims.map(({ change }) => change)
    const cacheKey = `${target.kind}:${target.id}`
    const key = objectiveResultDigest(changes)
    const cached = lookups.get(cacheKey)
    const isCurrent = cached?.key === key && now - cached.atMs < LOOKUP_REUSE_MS
    const lookup = isCurrent
      ? cached.result
      : changes.length === 0
        ? NOTHING_TO_LOOK_UP
        : await lookupObjectiveOwnership({
            provider: this.provider,
            enrollment,
            base,
            changes,
            reliedOnProvider
          })
    if (!isCurrent) {
      lookups.set(cacheKey, { key, atMs: now, result: lookup })
    }

    const isDeclared = claims.some((claim) => claim.declared !== null)
    const paths = changes.flatMap((change) => change.paths)
    const taskKeys = claims.flatMap(({ taskKey }) => taskKey ?? [])
    const planned = {
      taskKeys: tasks.map(({ taskKey }) => taskKey),
      paths: claims.flatMap(({ taskKey, change }) => (taskKey === null ? [] : change.paths))
    }
    const findings = [
      ...ownershipFindings({ tasks, claims, answer: lookup.answer }),
      ...extra,
      ...(declared?.problem
        ? [
            ownershipFinding(
              'declaration-unreadable',
              `The plan's ownership entry can't be read: ${declared.problem}`,
              { ...planned, rationale: declared.problem }
            )
          ]
        : declared === null
          ? [ownershipFinding('undeclared-plan', 'The plan declares no ownership.', planned)]
          : []),
      ...(lookup.providerProblem !== null
        ? [
            ownershipFinding(
              'owner-unavailable',
              `The Ownership plugin is enabled but didn't answer: ${lookup.providerProblem}. ${lookup.source === 'map' ? 'The map in the repository answered instead.' : 'Nothing else could answer.'}`,
              { paths, taskKeys }
            )
          ]
        : lookup.answer === null && isDeclared
          ? [
              ownershipFinding(
                'ownership-unknown',
                'Nobody could say who owns these changes: there is no usable mapping.',
                { paths, taskKeys }
              )
            ]
          : [])
    ]
    const subject = target.kind === 'diff' ? target.id : objectiveResultDigest([tasks, declared])
    const assessment = {
      target,
      subject,
      source: lookup.source,
      basis: lookup.basis,
      findings,
      mechanisms: ownershipEvidence(lookup.answer?.mechanisms ?? []),
      references: lookup.references
    }
    return this.objectiveStore.ownership.recordAssessment(enrollment.watcherId, {
      ...assessment,
      digest: objectiveResultDigest(assessment),
      firstAssessedAtMs: now,
      checkMs: isCurrent ? 0 : Math.round(performance.now() - started)
    })
  }
}
