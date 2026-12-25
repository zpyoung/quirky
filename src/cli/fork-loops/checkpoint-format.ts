import type {
  CheckpointMetrics,
  LoopExternalEffect,
  LoopRestorePreview,
  LoopRestoreRecord
} from '../../shared/fork-loops/loop-checkpoint'
import type { LoopCheckpointResults } from '../../shared/fork-loops/loop-checkpoint-api'

function formatMetrics(metrics: CheckpointMetrics | null): string {
  if (metrics === null) {
    return 'not measured'
  }
  return metrics.kind === 'reading'
    ? `${metrics.value} ${metrics.unit}`
    : `${metrics.passing}/${metrics.required} signals`
}

function formatEffects(effects: readonly LoopExternalEffect[]): string[] {
  return effects.length === 0
    ? []
    : [
        'Not undone by restoring files:',
        ...effects.map(({ kind, description }) => `  ${kind}: ${description}`)
      ]
}

export function formatCheckpointList({
  checkpoints,
  restores,
  effects
}: LoopCheckpointResults['list']): string {
  if (checkpoints.length === 0) {
    return 'No checkpoints.'
  }
  const lines = checkpoints.map((view) => {
    const { attempt, checkpoint } = view.reference
    const reason = view.withdrawnReason ?? view.ineligibleReason
    return [
      `${checkpoint}`,
      attempt === null ? 'before the first iteration' : `iteration ${attempt.n}`,
      formatMetrics(view.metrics),
      view.standing,
      ...view.roles,
      `restorable: ${view.recovery.state}`,
      ...(reason === null ? [] : [reason])
    ].join('  ')
  })
  const last = restores.at(-1)
  return [
    ...lines,
    ...(last ? [`Last restore: ${formatRestoreRecord(last)}`] : []),
    ...formatEffects(effects)
  ].join('\n')
}

export function formatRestorePreview(preview: LoopRestorePreview): string {
  const files = preview.files.map(({ path, change, state, owner, reason }) =>
    [`${state}`, change ?? 'unchanged', path, `(${owner})`, ...(reason ? [reason] : [])].join('  ')
  )
  return [
    files.length === 0 ? 'Nothing differs from this checkpoint.' : files.join('\n'),
    ...preview.recovery.reasons.map((reason) => `Not restorable: ${reason}`),
    ...formatEffects(preview.effects),
    ...(preview.diff === '' ? [] : ['', preview.diff.trimEnd()]),
    ...(preview.diffTruncated ? ['(diff cut short)'] : []),
    ...(files.length === 0 ? [] : ['', `Nothing was changed. Token: ${preview.token}`])
  ].join('\n')
}

export function formatRestoreRecord(record: LoopRestoreRecord): string {
  const reason = record.reason === null ? '' : `: ${record.reason}`
  const differs =
    record.differs.length === 0 ? '' : ` Left as they are now: ${record.differs.join(', ')}.`
  switch (record.state) {
    case 'applied':
      return `Restored ${record.files.join(', ')} from checkpoint ${record.checkpoint}.`
    case 'rolled-back':
      return `Restored nothing and put every file back${reason}.${differs}`
    case 'conflict':
      return `Restored nothing${reason}.`
    case 'applying':
      return `A restore of checkpoint ${record.checkpoint} has not finished.`
  }
}

export function formatCheckpointExport({ path, missing }: LoopCheckpointResults['export']): string {
  return [
    `Copied to ${path}`,
    ...(missing.length === 0 ? [] : [`Without these outputs: ${missing.join(', ')}`])
  ].join('\n')
}
