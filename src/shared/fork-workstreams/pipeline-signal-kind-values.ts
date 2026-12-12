import { hostUnionArms } from '../zod-salvage'
import type {
  PipelineActivityKind,
  PipelineLiaisonSignalKind,
  PipelineSignalKind
} from './workstream-pipeline-types'

export const PIPELINE_ACTIVITY_KIND_VALUES = hostUnionArms<PipelineActivityKind>({
  'pipeline-applied': true,
  'pipeline-switched': true,
  'stage-opened': true,
  'stage-passed': true,
  'stage-skipped': true,
  'stage-gate-failed': true,
  'stage-verdict-refused': true,
  'stage-stuck': true,
  'pipeline-completed': true,
  'stage-task-merged': true,
  'stage-task-stopped': true,
  'stage-checkpoint-closed': true,
  'stage-review-round-closed': true
})

export const PIPELINE_LIAISON_SIGNAL_KIND_VALUES = hostUnionArms<PipelineLiaisonSignalKind>({
  'pipeline-applied': true,
  'pipeline-switched': true,
  'pipeline-complete': true,
  'pipeline-stopped': true,
  'stage-passed': true,
  'stage-skipped': true,
  'stage-orchestrator-unresponsive': true
})

export const PIPELINE_SIGNAL_KIND_VALUES = hostUnionArms<PipelineSignalKind>({
  'pipeline-applied': true,
  'pipeline-switched': true,
  'pipeline-complete': true,
  'pipeline-stopped': true,
  'stage-opened': true,
  'stage-skipped': true,
  'stage-passed': true,
  'stage-session-launched': true,
  'stage-session-launch-failed': true,
  'stage-round-finished': true,
  'stage-rounds-ended': true,
  'stage-gate-passed': true,
  'stage-gate-failed': true,
  'stage-decision-settled': true,
  'stage-decision-reopened': true,
  'stage-session-idle': true,
  'stage-session-no-progress': true,
  'stage-session-over-budget': true,
  'stage-session-ended-early': true,
  'stage-question-unanswered': true,
  'stage-orchestrator-unresponsive': true,
  'stage-rewake': true,
  'stage-graph-accepted': true,
  'stage-graph-rejected': true,
  'stage-task-returned': true,
  'stage-task-stopped': true,
  'stage-task-superseded': true,
  'stage-merge-gate': true,
  'stage-checkpoint-opened': true,
  'stage-checkpoint-closed': true,
  'stage-lens-reported': true,
  'stage-lens-blocked': true,
  'stage-round-ready-for-rulings': true,
  'stage-finding-recurring': true,
  'stage-fix-packet-merged': true,
  'stage-slot-wait': true,
  'stage-main-tree-paused': true
})
