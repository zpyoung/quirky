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
import { commitInput, gatherStageHandoffItems } from './stage-handoff-items'
import { earlierSessions, stageHandoffRule } from './stage-handoff-rule'
import { stageAllowance } from './stage-progress-input'
import { stageRefereeAdvice } from './stage-referee'

/** The most text one worker can be started with. */
const WORKER_PROMPT_LIMIT = 32_768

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
  readResource?(ref: HandoffResourceRef, member: ScopeMember): Promise<HandoffResourceFound | null>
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
      readResource: async (ref) => (await sources.readResource?.(ref, member)) ?? null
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
  return handoff.status === 'ready' && handoff.text.length > WORKER_PROMPT_LIMIT
    ? { status: 'paused', reason: 'too_long_for_one_worker', subject: null }
    : handoff
}

const PAUSED: Record<string, string> = {
  goal_missing: 'The run has no goal to pass on.',
  required_grant_withdrawn: 'An input the stage requires is no longer allowed.',
  required_grant_unknown: 'Quirky could not confirm that an input the stage requires is allowed.',
  required_content_changed: 'An input the stage requires has changed since it was approved.',
  required_content_unavailable: 'An input the stage requires could not be read.',
  too_long_for_one_worker: 'The goal, criteria and evidence are too long for one agent.'
}

/** Card text for a start that was held back. */
export function handoffPausedBody(
  stage: PipelineStage,
  config: StageHandoff,
  { reason, subject }: Extract<Handoff, { status: 'paused' }>
): string {
  const resource = config.resources?.find((_, index) => subject === `resource-${index}`)
  const about = resource ? `${resource.provider} ${resource.id} at ${resource.revision}` : subject
  return [
    `No new agent was started on ${stage.name}.`,
    `${PAUSED[reason] ?? 'What it would be given is not valid.'} (${about ? `${reason}: ${about}` : reason})`
  ].join('\n')
}
