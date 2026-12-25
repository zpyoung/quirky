import { z } from 'zod'
import type { ResourceView } from '../../packages/plugin-sdk/live-resources'
import type { PairedResourceTarget } from './paired-resource-follower'

/** The read-only plugin whose rights decide what a paired device sees of a pipeline run. */
const LIVE_RUN_READER = 'lab.run-history'
const PROVIDER = 'quirky.pipelines'
const SHOWN_TEXT = 200
const SHOWN_COMMIT = 12

/** Follows one resource of the project that `workspace`, a worktree or folder, belongs to. */
function followTarget(workspace: string, type: string, key: string): PairedResourceTarget {
  return {
    reader: LIVE_RUN_READER,
    workspace,
    resource: { provider: PROVIDER, type, key },
    schemas: [1]
  }
}
export const recentRunsTarget = (workspace: string) =>
  followTarget(workspace, 'recent-runs', 'recent')
export const runDeliveryTarget = (workspace: string, runId: string) =>
  followTarget(workspace, 'run-delivery', runId)

const text = z
  .string()
  .transform((value) => (value.length > SHOWN_TEXT ? `${value.slice(0, SHOWN_TEXT - 1)}…` : value))
const optionalText = text.nullish().catch(null)
const count = z.number().int().nonnegative()
const progress = z.object({ done: count, total: count }).nullish().catch(null)

/** Loose about everything but the ID: a newer Pipelines may say more than this app knows. */
const recentRun = z.object({
  runId: z.string().min(1).max(256),
  pipelineName: text.catch(''),
  status: z.enum(['running', 'completed', 'stopped', 'unknown']).catch('unknown'),
  stageName: optionalText,
  pendingDecision: optionalText,
  progress
})
export type RecentRun = z.infer<typeof recentRun>

/** Newest first. A record that can't be read is left out. */
export function readRecentRuns(view: ResourceView): RecentRun[] {
  return [...view.records]
    .flatMap(([id, value]) => {
      const run = recentRun.safeParse(value)
      const place = /^recent\.(\d+)$/.exec(id)?.[1]
      return run.success && place ? [{ place: Number(place), run: run.data }] : []
    })
    .sort((a, b) => a.place - b.place)
    .map(({ run }) => run)
}

const checkState = z.enum(['verified', 'failed', 'stale', 'unverified', 'unknown']).catch('unknown')
const sourceState = z
  .enum(['current', 'stale', 'withheld', 'missing', 'unavailable'])
  .catch('unavailable')
const summaryRecord = z.object({
  delivery: z.enum(['running', 'stopped', 'verified', 'unverified', 'unknown']).catch('unknown'),
  status: optionalText,
  currentStageId: z.string().nullish().catch(null),
  progress,
  verification: z
    .object({ state: checkState.nullable(), verified: count, required: count })
    .nullish()
    .catch(null),
  cost: z
    .object({
      currency: z.string().max(16).nullish().catch(null),
      /** Whole millionths of the currency, as text. */
      micros: z
        .string()
        .regex(/^\d{1,18}$/)
        .nullish()
        .catch(null),
      quality: optionalText
    })
    .nullish()
    .catch(null),
  sources: z
    .array(z.object({ id: z.string(), state: sourceState, revision: count.nullish().catch(null) }))
    .max(16)
    .catch([])
})
const stageRecord = z.object({
  stageId: z.string(),
  name: optionalText,
  attempt: count.nullish().catch(null),
  pendingDecision: optionalText,
  verification: z
    .object({
      check: z.string().nullish().catch(null),
      checks: z
        .array(
          z.object({ state: checkState, digest: z.string().nullish().catch(null), at: z.string() })
        )
        .catch([])
    })
    .nullish()
    .catch(null)
})
type StageRecord = z.infer<typeof stageRecord>

type SourceId = 'run' | 'cost' | 'verification'
export type RunDeliveryView = Pick<
  z.infer<typeof summaryRecord>,
  'delivery' | 'progress' | 'verification' | 'cost'
> & {
  /** Null while no stage is open, or when the host doesn't say. */
  stage: { name: string; attempt: number | null } | null
  pendingDecision: string | null
  /** The newest commit that a check of the result passed on, shortened. */
  verifiedCommit: string | null
  /** The run's own revision, which every client that shows this state agrees on. */
  revision: number | null
  /** What is behind each part. A part without an entry has no known gap. */
  sources: Partial<Record<SourceId, z.infer<typeof sourceState>>>
}

/** A reproduction test passes on the code from before the change, so it verifies no result. */
const BASELINE_CHECK = 'test-fails-now'

function newestVerifiedCommit(stages: readonly StageRecord[]): string | null {
  const verified = stages
    .filter(({ verification }) => verification?.check !== BASELINE_CHECK)
    .flatMap(({ verification }) => verification?.checks ?? [])
    .flatMap(({ state, digest, at }) => (state === 'verified' && digest ? [{ digest, at }] : []))
    .sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0))
  return verified[0]?.digest.slice(0, SHOWN_COMMIT) ?? null
}

/** Null when the host sent no summary. Whatever is missing or unreadable stays unknown. */
export function readRunDelivery(view: ResourceView): RunDeliveryView | null {
  const parsed = summaryRecord.safeParse(view.records.get('summary'))
  if (!parsed.success) {
    return null
  }
  const { delivery, currentStageId, verification, cost, sources, ...summary } = parsed.data
  const stages = [...view.records].flatMap(([id, value]) => {
    const stage = id.startsWith('stage.') ? stageRecord.safeParse(value) : null
    return stage?.success ? [stage.data] : []
  })
  const current = stages.find(({ stageId }) => stageId === currentStageId)
  const stateOf = (id: SourceId) => sources.find((source) => source.id === id)
  return {
    delivery,
    progress: summary.progress,
    verification,
    cost,
    stage: current
      ? { name: current.name || current.stageId, attempt: current.attempt ?? null }
      : null,
    pendingDecision:
      current?.pendingDecision ??
      stages.find(({ pendingDecision }) => pendingDecision)?.pendingDecision ??
      null,
    verifiedCommit: newestVerifiedCommit(stages),
    revision: stateOf('run')?.revision ?? null,
    sources: {
      run: stateOf('run')?.state,
      cost: stateOf('cost')?.state,
      verification: stateOf('verification')?.state
    }
  }
}
