import {
  LoopTradeoffsSchema,
  OBJECTIVE_METRIC_ID,
  tradeoffMetrics,
  type LoopObjective,
  type LoopTradeoffs
} from '../../../../shared/fork-loops/adaptive-objective'
import {
  LoopCheckpointPolicySchema,
  type LoopCheckpointPolicy
} from '../../../../shared/fork-loops/loop-checkpoint-policy'
import { TRADEOFF_CHECKPOINT_POLICY } from '../../../../shared/fork-loops/loop-tradeoff-setup'
import { draftLines, type AdaptiveDraft } from './adaptive-draft-state'

const DEFAULT_TIMEOUT_SECONDS = 300

/** The numbers a goal also measures; undefined without any, and null when a row is incomplete. */
export function tradeoffsFrom(
  { tradeoffs, resultOrder }: Pick<AdaptiveDraft, 'tradeoffs' | 'resultOrder'>,
  before: LoopObjective | undefined,
  newId: () => string
): LoopTradeoffs | null | undefined {
  if (tradeoffs.length === 0) {
    return undefined
  }
  const stored = tradeoffMetrics(before)
  const ids = new Map([[OBJECTIVE_METRIC_ID, OBJECTIVE_METRIC_ID]])
  const metrics = tradeoffs.map((row) => {
    const {
      limit: _limit,
      label: _label,
      ...kept
    } = stored.find(({ id }) => id === row.key) ?? {
      id: newId(),
      timeoutSeconds: DEFAULT_TIMEOUT_SECONDS
    }
    ids.set(row.key, kept.id)
    const label = row.name.trim()
    return {
      ...kept,
      ...(label === '' ? {} : { label }),
      command: row.command.trim(),
      unit: row.unit.trim(),
      direction: row.better === 'higher' ? 'increase' : 'decrease',
      minimumChange: row.minimumChange.trim() === '' ? undefined : Number(row.minimumChange),
      ...(row.limit.trim() === '' ? {} : { limit: Number(row.limit) })
    }
  })
  const order = resultOrder?.flatMap((key) => ids.get(key) ?? []) ?? []
  const parsed = LoopTradeoffsSchema.safeParse({ metrics, ...(order.length > 0 ? { order } : {}) })
  return parsed.success ? parsed.data : null
}

/** What a loop that compares results keeps of each; null when a path can't be kept. */
export function checkpointsFrom(
  { keepOutputs }: Pick<AdaptiveDraft, 'keepOutputs'>,
  stored: LoopCheckpointPolicy | undefined
): LoopCheckpointPolicy | null {
  const { outputs: _outputs, ...policy } = stored ?? TRADEOFF_CHECKPOINT_POLICY
  const outputs = draftLines(keepOutputs)
  const parsed = LoopCheckpointPolicySchema.safeParse({
    ...policy,
    ...(outputs.length > 0 ? { outputs } : {})
  })
  return parsed.success ? parsed.data : null
}
