import type { ExecutionSnapshotStateResult } from '@quirky/plugin-sdk'
import type { HandoffManifest } from '@quirky/plugin-sdk/handoff'
import type {
  AttemptRecord,
  LaunchSnapshot,
  MechanismRef,
  RequirementsRef,
  ResourceInput,
  RunLineage
} from '../contracts/replay-records-v2'
import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import type { PipelineRunRecord, StageRunState, StageSessionRole } from '../engine/run-state'
import { sha256Hex, type PipelinesDb } from '../store/pipelines-db'
import { ArtifactStore } from './artifact-store'
import { EvidenceLedger } from './evidence-ledger'
import { attemptKey, stageRecords } from './stage-records'

/** Raise when the engine changes what it passes to a new session. */
const SESSION_POLICY_REVISION = 1

/** What the caller of a start may pin beside the brief. Pipelines stores it and never reads it. */
export type RunLaunchContext = {
  acceptanceCriteria?: string
  lineage?: Partial<RunLineage>
  requirements?: RequirementsRef
  mechanism?: MechanismRef
}

/** A selected input for one worker, with its text when Pipelines is to keep a copy. */
export type SuppliedResource = Omit<ResourceInput, 'content'> & {
  content:
    | { state: 'retained'; body: string }
    | Exclude<ResourceInput['content'], { state: 'retained' }>
}

export type WorkerAttempt = {
  operationId: string
  member: ScopeMember
  attempt: number
  round: number
  role: StageSessionRole
  cast: { agent: string; model: string | null; effort: string | null; family: string }
  skill: string | null
  prompt: string
  continueRequested: boolean
  relaunchOf: string | null
  checkpoint: ExecutionSnapshotStateResult | null
  resources: readonly SuppliedResource[]
  /** Set when the stage chose what this session inherits. */
  handoff?: HandoffManifest
}

/** Records what each run was given and did. It never decides anything for the engine. */
export class RunEvidence {
  readonly artifacts: ArtifactStore
  readonly ledger: EvidenceLedger

  constructor(private readonly store: PipelinesDb) {
    this.artifacts = new ArtifactStore(store)
    this.ledger = new EvidenceLedger(store)
  }

  keepsContent(projectKey: string): boolean {
    return this.artifacts.keepsContent(projectKey)
  }

  /** Both join the run's own transaction. A record that can't be made must not stop the run. */
  recordLaunch(
    run: PipelineRunRecord,
    launch: { members: readonly ScopeMember[]; brief: string | null; context: RunLaunchContext }
  ): void {
    this.withoutStoppingTheRun(run, () =>
      this.ledger.saveSnapshot(run.projectKey, run.runId, this.launchSnapshot(run, launch))
    )
  }

  recordProgress(run: PipelineRunRecord): void {
    this.withoutStoppingTheRun(run, () => {
      const written = this.ledger.keys(run.projectKey, run.runId)
      const snapshot = this.ledger.snapshot(run.projectKey, run.runId)
      for (const stage of run.definition.stages) {
        const state = run.stages[stage.id]
        if (!state) {
          continue
        }
        this.withoutStoppingTheRun(run, () => {
          for (const record of stageRecords({
            run,
            stage,
            state,
            artifacts: this.artifacts,
            requirements: 'unknown' in snapshot ? null : snapshot.requirements,
            isNew: (key) => !written.has(key),
            attemptRound: (key) =>
              this.ledger
                .records(run.projectKey, run.runId)
                .filter((record) => record.record === 'attempt')
                .find((record) => record.key === key)?.round
          })) {
            // One record that can't be saved must not take the ones after it along.
            this.withoutStoppingTheRun(run, () =>
              this.ledger.append(run.projectKey, run.runId, record)
            )
          }
        })
      }
    })
  }

  /** Fills in what a run from an older version still says, without a launch snapshot. */
  recordHistorical(run: PipelineRunRecord): void {
    if ('unknown' in this.ledger.snapshot(run.projectKey, run.runId)) {
      this.store.transaction(() => this.recordProgress(run))
    }
  }

  /** Saved before the worker is asked to start, so an interrupted start is still visible. */
  recordAttempt(
    run: PipelineRunRecord,
    stage: PipelineStage,
    worker: WorkerAttempt,
    at: string
  ): string {
    let key = attemptKey(run.runId, worker.operationId)
    this.withoutStoppingTheRun(run, () =>
      this.store.transaction(() => {
        const written = this.ledger.keys(run.projectKey, run.runId)
        if (written.has(refusalKey(key))) {
          // Trying a refused start again uses what the pipeline and workspace hold by then.
          key = attemptKey(run.runId, `${worker.operationId}:${inputsDigest(worker)}`)
        }
        if (!written.has(key)) {
          this.ledger.append(
            run.projectKey,
            run.runId,
            this.attemptRecord(run, stage, worker, key, at)
          )
        }
      })
    )
    return key
  }

  recordRefusedLaunch(
    run: PipelineRunRecord,
    stage: PipelineStage,
    member: Pick<ScopeMember, 'memberKey' | 'hostId'> & Pick<WorkerAttempt, 'attempt' | 'round'>,
    key: string,
    reason: string,
    at: string
  ): void {
    this.withoutStoppingTheRun(run, () =>
      this.ledger.append(run.projectKey, run.runId, {
        record: 'launch',
        key: refusalKey(key),
        at,
        stageId: stage.id,
        member: { key: member.memberKey, host: member.hostId },
        attempt: member.attempt,
        round: member.round,
        attemptKey: key,
        outcome: 'refused',
        reason,
        sessionId: null,
        model: { unknown: 'not_started' },
        chargeId: null
      })
    )
  }

  /** Which session each handoff started, for the run's own history page. */
  handoffs(projectKey: string, runId: string) {
    const records = this.ledger.records(projectKey, runId)
    const sessions = new Map(
      records.flatMap((record) =>
        record.record === 'launch' && record.attemptKey
          ? [[record.attemptKey, record.sessionId] as const]
          : []
      )
    )
    return records.flatMap((record) =>
      record.record === 'attempt' && record.handoff
        ? [
            {
              sessionId: sessions.get(record.key) ?? null,
              resetReason: record.resetReason,
              policy: record.handoff.policy,
              passed: record.handoff.inputs.length,
              withheld: record.handoff.audit.withheld,
              gaps: record.handoff.isolation.gaps
            }
          ]
        : []
    )
  }

  private launchSnapshot(
    run: PipelineRunRecord,
    {
      members,
      brief,
      context
    }: { members: readonly ScopeMember[]; brief: string | null; context: RunLaunchContext }
  ): LaunchSnapshot {
    const owned = { projectKey: run.projectKey, runId: run.runId, owner: 'launch' }
    const tracker = run.oneOff?.trackerRef
    const text = (value: unknown) => (typeof value === 'string' && value ? value : null)
    const namespace = text(tracker?.namespace)
    const trackerId = text(tracker?.id)
    const commits = run.definition.stages.map(({ id }) => run.stages[id]?.startingCommitByMember)
    return {
      capturedAt: run.startedAt,
      lineage: {
        purpose: context.lineage?.purpose ?? null,
        parentRunId: context.lineage?.parentRunId ?? null,
        parentAttempt: context.lineage?.parentAttempt ?? null
      },
      brief: brief?.trim()
        ? this.artifacts.put({ ...owned, kind: 'brief', audience: 'worker' }, brief)
        : null,
      acceptanceCriteria: context.acceptanceCriteria
        ? this.artifacts.put(
            { ...owned, kind: 'acceptance-criteria', audience: 'worker' },
            context.acceptanceCriteria
          )
        : null,
      tracker:
        namespace && trackerId
          ? { namespace, id: trackerId, uid: text(tracker?.uid), kind: text(tracker?.kind) }
          : null,
      definition: {
        id: run.pipelineId,
        revision: run.definitionRevision,
        digest: run.definitionDigest,
        artifact: this.artifacts.put(
          { ...owned, kind: 'definition', audience: 'audit' },
          run.definition
        )
      },
      members: members.map((member) => ({
        key: member.memberKey,
        host: member.hostId,
        kind: member.kind,
        repoId: member.repoId,
        ownership: member.ownership,
        remote: member.remote,
        baseCommit: commits.find((byMember) => byMember?.[member.memberKey])?.[
          member.memberKey
        ] ?? { unknown: member.kind === 'folder' ? 'folder_workspace' : 'git_unreadable' }
      })),
      requirements: context.requirements ?? null,
      mechanism: context.mechanism ?? null
    }
  }

  private attemptRecord(
    run: PipelineRunRecord,
    stage: PipelineStage,
    worker: WorkerAttempt,
    key: string,
    at: string
  ): AttemptRecord {
    const state = run.stages[stage.id]!
    const { member, cast, checkpoint } = worker
    const previous = this.ledger
      .records(run.projectKey, run.runId)
      .filter(
        (record): record is AttemptRecord =>
          record.record === 'attempt' && record.member.key === member.memberKey
      )
    const snapshot = this.ledger.snapshot(run.projectKey, run.runId)
    const owned = { projectKey: run.projectKey, runId: run.runId, audience: 'worker' as const }
    const instructions = this.artifacts.put(
      { ...owned, kind: 'instructions', owner: key },
      worker.prompt
    )
    const resources = worker.resources.map((resource, index): ResourceInput => ({
      ...resource,
      content:
        resource.content.state === 'retained'
          ? {
              state: 'retained',
              artifact: this.artifacts.put(
                { ...owned, kind: 'resource', owner: `${key}:${index}` },
                resource.content.body
              )
            }
          : resource.content
    }))
    const launchInputs = 'unknown' in snapshot ? [] : [snapshot.brief, snapshot.acceptanceCriteria]
    return {
      record: 'attempt',
      key,
      at,
      stageId: stage.id,
      member: { key: member.memberKey, host: member.hostId },
      attempt: worker.attempt,
      round: worker.round,
      role: worker.role,
      parent: previous.at(-1)?.key ?? null,
      resetReason: resetReason(state, worker, previous),
      policy: worker.handoff?.policy ?? {
        requested: worker.continueRequested ? 'continue' : 'fresh',
        effective: 'fresh',
        reason: worker.continueRequested ? 'continue_not_supported' : null,
        revision: SESSION_POLICY_REVISION
      },
      ...(worker.handoff ? { handoff: worker.handoff } : {}),
      checkpoint:
        checkpoint?.state === 'git' && checkpoint.headOid
          ? { commit: checkpoint.headOid, changes: checkpoint.dirty ? 'uncommitted' : 'clean' }
          : { unknown: checkpointProblem(checkpoint) },
      agent: cast.agent,
      model: cast.model ?? { unknown: 'agent_default' },
      provider: { unknown: 'not_reported_by_host' },
      modelFamily: cast.family === 'unknown' ? null : cast.family,
      effort: cast.effort,
      runtime: { unknown: 'not_reported_by_host' },
      tools: { unknown: 'not_reported_by_host' },
      skill: worker.skill
        ? { id: worker.skill, revision: { unknown: 'not_reported_by_host' } }
        : null,
      instructions,
      resources,
      allowedArtifacts: [
        ...launchInputs.flatMap((ref) => (ref ? [{ ...ref, audience: 'worker' as const }] : [])),
        instructions,
        ...resources.flatMap(({ content }) =>
          content.state === 'retained' ? [content.artifact] : []
        )
      ],
      previousAttempts: previous.slice(-64).map((record) => record.key)
    }
  }

  private withoutStoppingTheRun(run: PipelineRunRecord, record: () => void): void {
    try {
      record()
    } catch (error) {
      console.error('Could not record pipeline run evidence', run.runId, error)
    }
  }
}

function refusalKey(attempt: string): string {
  return `${attempt}.refused`
}

function inputsDigest({ cast, skill, prompt, checkpoint, resources }: WorkerAttempt): string {
  const held = checkpoint?.state === 'git' ? [checkpoint.headOid, checkpoint.dirty] : null
  return sha256Hex(JSON.stringify([cast, skill, prompt, held, resources]))
}

function checkpointProblem(checkpoint: ExecutionSnapshotStateResult | null): string {
  if (!checkpoint) {
    return 'workspace_not_observed'
  }
  if (checkpoint.state === 'unavailable') {
    return checkpoint.reason
  }
  return checkpoint.state === 'folder' ? 'folder_workspace' : 'unborn_head'
}

function resetReason(
  state: StageRunState,
  worker: WorkerAttempt,
  previous: readonly AttemptRecord[]
): string {
  if (worker.relaunchOf) {
    return 'relaunched'
  }
  if (worker.handoff?.inputs.some(({ kind }) => kind === 'steering')) {
    return 'owner-answered'
  }
  if (worker.role === 'check') {
    return 'review-requested'
  }
  const lastReview = state.verdicts.findLast(
    ({ memberKey }) => memberKey === worker.member.memberKey
  )
  if (worker.role === 'fix' || lastReview?.status === 'fail') {
    return 'review-rejected'
  }
  if (state.attempts > 0) {
    return 'checks-failed'
  }
  return previous.length > 0 ? 'stage-opened' : 'run-started'
}
