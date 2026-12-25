import {
  canonicalEffectInput,
  decideEffect,
  type EffectIdentity
} from '@quirky/plugin-sdk/effect-receipts'
import { z } from 'zod'
import { scopeStartWorkerParams } from '../contracts/workstreams-scope-v1'
import { modelFamilySchema } from '../domain/pipeline-schema'
import { stageUsesHandoffs } from '../domain/stage-sides'
import { attemptKey } from '../replay/stage-records'
import { sha256Hex } from '../store/pipelines-db'
import type { StoredEffect } from './effect-receipt-rows'
import type { GivenUpStart, PipelineRunRecord } from './run-state'
import type { PipelineRunStore } from './run-store'

export const STAGE_LAUNCH = 'stage.launch'
const UNRESOLVED = ['executing', 'unknown'] as const

export function isUnresolvedLaunch(launch: StoredEffect | null): launch is StoredEffect {
  return launch !== null && UNRESOLVED.some((status) => status === launch.status)
}

const effectIdentity = z.object({
  v: z.literal(1),
  kind: z.string(),
  operationId: z.string(),
  hostId: z.string(),
  workspaceId: z.string().nullable(),
  taskId: z.string().nullable(),
  attempt: z.number().nullable(),
  inputDigest: z.string(),
  observedRevision: z.string().nullable(),
  authorizedBy: z.object({
    kind: z.enum(['job-lease', 'scope-lease', 'owner']),
    id: z.string(),
    epoch: z.number().nullable()
  }),
  policy: z.enum(['never', 'after-failure', 'same-operation'])
})

/** What one stage launch asks for, saved before it is sent. Never holds the lease or its token. */
const stageLaunchIntent = z.object({
  v: z.literal(1),
  identity: effectIdentity,
  runId: z.string(),
  stageId: z.string(),
  attempts: z.number(),
  round: z.number(),
  /** Set when this agent changes work already judged in `round`, so binding it starts the next one. */
  opensRound: z.boolean().optional(),
  family: modelFamilySchema,
  castReason: z.string(),
  relaunchOf: z.string().nullable(),
  /** Its replay record; the sent request doesn't carry it. */
  attemptKey: z.string().optional(),
  /** The exact copies in its text, whose owners are asked again before a repeat. */
  copies: z
    .array(
      z.object({ provider: z.string(), id: z.string(), revision: z.string(), digest: z.string() })
    )
    .optional(),
  request: scopeStartWorkerParams.omit({ leaseId: true, token: true })
})

export type StageLaunchIntent = z.infer<typeof stageLaunchIntent>

/** The round this launch's agent works in. */
export function launchRound(intent: Pick<StageLaunchIntent, 'round' | 'opensRound'>): number {
  return intent.round + (intent.opensRound ? 1 : 0)
}

const launchPosition = z.object({
  attempts: z.number(),
  round: z.number(),
  request: z.object({ expectedEpoch: z.number() })
})

export function stageLaunchIdentity(
  request: StageLaunchIntent['request'],
  context: { workspaceId: string | null; runId: string; attempt: number; leaseId: string }
): EffectIdentity {
  // the membership revision only fences the request; it does not change what the agent does.
  const input = { ...request, expectedMembershipRevision: undefined }
  return {
    v: 1,
    kind: STAGE_LAUNCH,
    operationId: request.operationId,
    hostId: request.hostId,
    workspaceId: context.workspaceId,
    taskId: context.runId,
    attempt: context.attempt,
    inputDigest: sha256Hex(canonicalEffectInput(input)),
    observedRevision: null,
    authorizedBy: { kind: 'scope-lease', id: context.leaseId, epoch: request.expectedEpoch },
    // Workstreams refuses a repeated operation ID, so an unanswered launch may be asked again.
    policy: 'same-operation'
  }
}

/**
 * The stage's launch that has no answer yet. Its operation ID and request are the ones to reuse.
 * One left from an earlier attempt, round or scope epoch no longer speaks for the stage. A row that
 * can't be read holds the stage as unknown with no intent, so it is never sent again.
 *
 * A stage with a handoff names the launch its newest start waits on, because one that was given up
 * stays unknown in the same attempt and round.
 */
export function unresolvedStageLaunch(
  runs: PipelineRunStore,
  run: PipelineRunRecord,
  stageId: string
): { status: string; intent: StageLaunchIntent | null } | null {
  const stage = run.definition.stages.find(({ id }) => id === stageId)
  const state = run.stages[stageId]
  const key = { runId: run.runId, stageId }
  if (stage && stageUsesHandoffs(stage)) {
    const { launch, id } = state?.startingHandoff ?? {}
    if (run.status !== 'running') {
      // ending a run lets go of its launch, and leaves the receipt of an unanswered one.
      const last = runs.findStageEffect(run.projectKey, STAGE_LAUNCH, key, UNRESOLVED)
      return last && attemptKey(run.runId, last.operationId) === id ? readableLaunch(last) : null
    }
    const saved = launch ? runs.readEffect(run.projectKey, launch, STAGE_LAUNCH) : null
    return isUnresolvedLaunch(saved) ? readableLaunch(saved) : null
  }
  const row = runs.findStageEffect(run.projectKey, STAGE_LAUNCH, key, UNRESOLVED)
  if (!row || !state) {
    return null
  }
  const position = launchPosition.safeParse(row.payload)
  if (
    position.success &&
    (position.data.attempts !== state.attempts ||
      position.data.round !== state.round ||
      position.data.request.expectedEpoch !== run.scopeEpoch)
  ) {
    return null
  }
  return readableLaunch(row)
}

/** The stage's newest answered launch, if it was refused. One that started since outdates a refusal. */
export function lastRefusedLaunch(
  runs: PipelineRunStore,
  run: PipelineRunRecord,
  stageId: string
): StoredEffect | null {
  const key = { runId: run.runId, stageId }
  const last = runs.findStageEffect(run.projectKey, STAGE_LAUNCH, key, ['failed', 'succeeded'])
  return last?.status === 'failed' ? last : null
}

/** What a given-up start asked for, while that can still be asked again and has no answer. */
export function givenUpIntent(
  runs: PipelineRunStore,
  projectKey: string,
  { launch }: GivenUpStart
): StageLaunchIntent | null {
  const saved = runs.readEffect(projectKey, launch, STAGE_LAUNCH)
  return isUnresolvedLaunch(saved) ? readableLaunch(saved).intent : null
}

/** The given-up start that must be answered before this run starts another agent. */
export function startHoldingNextAgent(
  runs: PipelineRunStore,
  run: PipelineRunRecord
): StageLaunchIntent | null {
  for (const { givenUpStart } of Object.values(run.stages)) {
    const intent =
      givenUpStart && !givenUpStart.ownerTold
        ? givenUpIntent(runs, run.projectKey, givenUpStart)
        : null
    if (intent) {
      return intent
    }
  }
  return null
}

/** Whether an agent this run asked for may be at work, although nobody heard that it started. */
export function mayHaveUnheardAgent(runs: PipelineRunStore, run: PipelineRunRecord): boolean {
  const { status, currentStageId, projectKey } = run
  return status === 'running'
    ? (currentStageId !== null && unresolvedStageLaunch(runs, run, currentStageId) !== null) ||
        // erasing what a given-up start asked for says nothing about its agent.
        Object.values(run.stages).some(
          ({ givenUpStart: start }) =>
            start && isUnresolvedLaunch(runs.readEffect(projectKey, start.launch, STAGE_LAUNCH))
        )
    : run.definition.stages.some(({ id }) => unresolvedStageLaunch(runs, run, id) !== null)
}

export function readableLaunch(row: StoredEffect): {
  status: string
  intent: StageLaunchIntent | null
} {
  const intent = stageLaunchIntent.safeParse(row.payload)
  return intent.success
    ? { status: row.status, intent: intent.data }
    : { status: 'unknown', intent: null }
}

const { role, memberKey } = scopeStartWorkerParams.shape
const savedAuthor = z.object({
  family: modelFamilySchema,
  request: z.object({ role, memberKey })
})

/** Whose work a saved launch asked for, which outlives its text. */
export function launchAuthor(launch: StoredEffect | null) {
  const author = savedAuthor.safeParse(launch?.payload)
  return author.success ? author.data : null
}

/** Whether a saved receipt lets this launch be sent. The Workstreams boundary has no lookup. */
export function decideStageLaunch(
  stored: StoredEffect | null,
  current: EffectIdentity
): ReturnType<typeof decideEffect> {
  // nothing started, so a changed request under this ID replaces the old one.
  if (!stored || stored.status === 'failed') {
    return 'execute'
  }
  const state = z
    .enum(['prepared', 'executing', 'succeeded', 'canceled', 'unknown'])
    .parse(stored.status)
  const { identity } = z.object({ identity: effectIdentity }).parse(stored.payload)
  return decideEffect({ stored: { identity, state }, current, observed: 'unsupported' })
}
