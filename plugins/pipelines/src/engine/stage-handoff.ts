import type { ExecutionSnapshotStateResult } from '@quirky/plugin-sdk'
import {
  createHandoff,
  resolveHandoffPolicy,
  type Handoff,
  type HandoffChoice,
  type HandoffEffect,
  type HandoffResolution,
  type HandoffResourceFound,
  type HandoffResourceRef
} from '@quirky/plugin-sdk/handoff'
import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import {
  bindsMemberContent,
  type PipelineStage,
  type StageHandoff
} from '../domain/pipeline-schema'
import type { StageSide } from '../domain/stage-sides'
import { machineProof, recordedHeads } from '../gates/accepted-proof'
import type { RunDetail } from '../history/run-history'
import { sha256Hex } from '../store/pipelines-db'
import type { PipelineRunRecord, StageDecisionRecord, StageRunState } from './run-state'
import { stageBriefSchema } from './stage-brief-limit'
import { commitInput, gatherStageHandoffItems } from './stage-handoff-items'
import { earlierSessions, stageHandoffRule } from './stage-handoff-rule'
import { stageAllowance } from './stage-progress-input'
import { stageRefereeAdvice } from './stage-referee'

type StageStart = {
  run: PipelineRunRecord
  stage: PipelineStage
  state: StageRunState
  member: ScopeMember
  side: StageSide
  config: StageHandoff
}

/** Read again at every start. A source that is missing never counts as a yes. */
export type StageHandoffSources = {
  readResource?(
    ref: HandoffResourceRef,
    worker: {
      run: Pick<PipelineRunRecord, 'projectKey' | 'runId' | 'pipelineName'>
      memberKey: string
    }
  ): Promise<HandoffResourceFound | null>
  /** Writes outside the workspace whose outcome is still unknown, or already applied. */
  effects?(run: PipelineRunRecord, member: ScopeMember): Promise<HandoffEffect[]>
  /** Replaces the stage's own referee as the source of advice. */
  advice?(start: Omit<StageStart, 'config'>): Promise<HandoffChoice | null>
}

async function adviceFor(
  start: Omit<StageStart, 'config'>,
  { advice }: StageHandoffSources
): Promise<HandoffChoice | null> {
  return advice ? advice(start) : stageRefereeAdvice(start)
}

/** `canKeep` says whether leaving the last session at work is an option. */
export async function resolveStageHandoff(
  { config, ...start }: StageStart,
  canKeep: boolean,
  sources: StageHandoffSources
): Promise<HandoffResolution> {
  const { state, member, side } = start
  const last = earlierSessions(state, member.memberKey, side).at(-1)
  return resolveHandoffPolicy({
    requested: config.policy,
    session: !last ? 'none' : last.endedAt === null ? 'eligible' : 'lost',
    // Workspaces are shared and agents load their own memory, so neither is promised.
    host: {
      freshSession: true,
      continueSession: canKeep,
      workspace: 'shared',
      memory: 'unverified'
    },
    allowed:
      side === 'check'
        ? ['handoff', 'evidence-only', 'clean']
        : ['continue', 'handoff', 'evidence-only', 'clean'],
    rule: stageHandoffRule(state, member.memberKey, side),
    recommendation: config.policy === 'adaptive' ? await adviceFor(start, sources) : null
  })
}

const cleanAt = (headOid: string): ExecutionSnapshotStateResult => ({
  state: 'git',
  headOid,
  dirty: false,
  dirtyPaths: [],
  branch: null,
  activeSessions: 0
})

/** The last commit an earlier stage's own check, not a person, still proves. */
function verifiedCheckpoint(
  run: PipelineRunRecord,
  stage: PipelineStage,
  member: ScopeMember,
  workspace: ExecutionSnapshotStateResult
) {
  const index = run.definition.stages.findIndex(({ id }) => id === stage.id)
  const current = workspace.state === 'git' ? workspace.headOid : null
  const proofAt = (prior: PipelineStage, at: string) =>
    machineProof(run, prior, member, cleanAt(at))
  // a commit that one stage passed is not verified while a repeat of another says otherwise.
  const isRefuted = (at: string) =>
    run.definition.stages
      .slice(0, index)
      .some(
        (prior) =>
          prior.recheck &&
          run.stages[prior.id]?.status === 'passed' &&
          proofAt(prior, at).reasons[0]?.startsWith('status_')
      )
  for (const prior of run.definition.stages.slice(0, index).toReversed()) {
    const state = run.stages[prior.id]
    if (state?.passedBy !== 'gate' || !bindsMemberContent(prior)) {
      continue
    }
    const heads = recordedHeads(state.gateResults, member.memberKey).toReversed()
    // a stage that rechecks its work can prove several commits, or an older one than it checked last.
    const head = [...heads.filter((at) => at === current), ...heads].find(
      (at) => proofAt(prior, at).applicability === 'applies' && !isRefuted(at)
    )
    if (head) {
      return {
        owner: 'quirky.pipelines',
        id: `commit:${head}`,
        digest: sha256Hex(JSON.stringify([member.workspaceId, head])),
        problem: null
      }
    }
  }
  return null
}

/** Pins what one new session of a stage is given, or says why it must not start. */
export async function createStageHandoff(
  start: StageStart & {
    id: string
    resolution: HandoffResolution
    instructions: string
    steering: readonly StageDecisionRecord[]
    workspace: ExecutionSnapshotStateResult
    cost: RunDetail['run']['cost'] | undefined
    nowMs: number
  },
  sources: StageHandoffSources
): Promise<Handoff> {
  const { run, stage, state, member, workspace } = start
  const input = workspace.state === 'git' ? commitInput(workspace.headOid) : null
  const attempts = state.sessions.filter(({ memberKey }) => memberKey === member.memberKey)
  const { prUrl } = run.oneOff ?? {}
  const handoff = createHandoff({
    id: start.id,
    start: 'new-attempt',
    resolution: start.resolution,
    input,
    checkpoint: verifiedCheckpoint(run, stage, member, workspace),
    parentAttempt: earlierSessions(state, member.memberKey, start.side).at(-1)?.attemptKey ?? null,
    previousAttempts: attempts.flatMap(({ attemptKey }) => attemptKey ?? []).slice(-64),
    items: await gatherStageHandoffItems({
      ...start,
      input,
      uncommitted: workspace.state === 'git' && workspace.dirty,
      readResource: async (ref) =>
        (await sources.readResource?.(ref, { run, memberKey: member.memberKey })) ?? null
    }),
    authority: {
      permissions: [run.scopeId, `epoch:${run.scopeEpoch}`],
      approvals: run.definition.stages
        .flatMap(({ id }) => run.stages[id]?.decisions ?? [])
        .filter(
          ({ optionId, notApplied }) =>
            !notApplied && (optionId === 'approve' || optionId === 'accept')
        )
        .map(({ decisionId }) => decisionId)
        .slice(-128),
      authors: run.authorSessionIds.slice(-128)
    },
    allowance: stageAllowance(stage, state, start.cost, start.nowMs),
    effects: [
      ...(prUrl
        ? [
            {
              operation: 'open-pull-request',
              owner: 'quirky.pipelines',
              state: 'applied' as const,
              receipt: null,
              description: `Pull request ${prUrl} is open`
            }
          ]
        : []),
      ...((await sources.effects?.(run, member)) ?? [])
    ]
  })
  return handoff.status === 'ready' && !stageBriefSchema.safeParse(handoff.text).success
    ? { status: 'paused', reason: 'too_long_for_one_worker', subject: null }
    : handoff
}

const PAUSED: Record<string, string> = {
  goal_missing: 'The run has no goal to pass on.',
  too_long_for_one_worker:
    'The goal, criteria, evidence and exact copies are too long for one agent.'
}

const COPY_PROBLEM: Record<string, (copy: string) => string> = {
  required_grant_withdrawn: (copy) => `${copy} is no longer allowed.`,
  required_grant_unknown: (copy) =>
    `Quirky couldn't confirm that ${copy.toLowerCase()} is allowed.`,
  required_expired: (copy) => `${copy} has expired.`,
  required_deleted: (copy) => `${copy} was deleted.`,
  required_content_changed: (copy) => `${copy} doesn't match what was approved.`,
  required_content_unavailable: (copy) => `${copy} isn't available.`
}

/** By its place in the stage's list: a card reaches devices that must not see the copy's name. */
function pausedCopy(config: StageHandoff, reason: string, subject: string | null): string | null {
  const index = config.resources?.findIndex((_, place) => subject === `resource-${place}`) ?? -1
  const copy = `Exact copy ${index + 1}`
  return index === -1
    ? null
    : (COPY_PROBLEM[reason]?.(copy) ?? `${copy} can't be passed on (${reason}).`)
}

/** Card text for a start that was held back. */
export function handoffPausedBody(
  stage: PipelineStage,
  config: StageHandoff,
  { reason, subject }: Extract<Handoff, { status: 'paused' }>
): string {
  return [
    `No new agent was started on ${stage.name}.`,
    pausedCopy(config, reason, subject) ??
      `${PAUSED[reason] ?? 'What it would be given is not valid.'} (${subject ? `${reason}: ${subject}` : reason})`
  ].join('\n')
}
