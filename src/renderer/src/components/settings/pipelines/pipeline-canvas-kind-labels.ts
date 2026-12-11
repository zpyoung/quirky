import { translate } from '@/i18n/i18n'
import type { PipelineStage } from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import type { StagePopoverTab } from './StageEditorPopover'

export type StageKindNodeLabels = {
  kind: 'task-graph' | 'review'
  accentColor: string
  tab: StagePopoverTab
  top: string
  bottom: string
  full: string
}

/** Canvas node text for the task-graph and review stage kinds; null for standard stages. */
export function stageKindNodeLabels(stage: PipelineStage): StageKindNodeLabels | null {
  const config = stage.taskGraph
  if (stage.kind === 'task-graph' && config) {
    const kindLabel = translate('settings.pipelines.canvas.taskGraph', 'Task graph')
    const width = translate('settings.pipelines.canvas.width', 'width {{n}}', { n: config.width })
    const checkpoints = config.checkpoints.enabled
      ? translate('settings.pipelines.canvas.checkpointsOn', 'checkpoints on')
      : translate('settings.pipelines.canvas.checkpointsOff', 'checkpoints off')
    const onCi = config.gate.fullSuite.ci !== null
    const gate = translate('settings.pipelines.canvas.gateCi', 'Gate: full suite (CI)')
    return {
      kind: 'task-graph',
      accentColor: 'var(--agent-working)',
      tab: 'tasks',
      top: `${kindLabel} · ${width}`,
      bottom: onCi
        ? translate('settings.pipelines.canvas.gateCiShort', 'Suite on CI')
        : checkpoints,
      full: `${kindLabel} · ${width} · ${checkpoints}${onCi ? ` · ${gate}` : ''}`
    }
  }
  const review = stage.review
  if (stage.kind === 'review' && review) {
    const kindLabel = translate('settings.pipelines.canvas.review', 'Review')
    const lenses = translate('settings.pipelines.canvas.lensCount', '{{n}} lenses', {
      n: review.lenses.length
    })
    const exit = translate(
      'settings.pipelines.canvas.reviewExit',
      '≤ {{threshold}} · cap {{cap}}',
      {
        threshold: review.threshold,
        cap: review.roundCap
      }
    )
    return {
      kind: 'review',
      accentColor: 'var(--agent-question)',
      tab: 'lenses',
      top: `${kindLabel} · ${lenses}`,
      bottom: exit,
      full: `${kindLabel} · ${lenses} · ${exit}`
    }
  }
  return null
}
