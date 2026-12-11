import type { PipelineSignalKind } from '../../shared/fork-workstreams/workstream-pipeline-types'
import { LIAISON_PIPELINE_SIGNAL_KINDS } from './pipeline-stage-helpers'
import type { WorkstreamSignalKind } from './workstream-service-ports'

/** The kinds #768 already sends plus pipeline signals (except stage-rewake), which collapse into an unread wake with the same subject. */
const DEDUPED_PIPELINE_SIGNAL_KINDS: Record<Exclude<PipelineSignalKind, 'stage-rewake'>, true> = {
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
}

export const DEDUPED_SIGNAL_KINDS: Partial<Record<WorkstreamSignalKind, true>> = {
  'worker-needs-input': true,
  'worker-stopped': true,
  'todo-changed': true,
  'escalation-settled': true,
  'member-changed': true,
  'worker-quiet': true,
  ...DEDUPED_PIPELINE_SIGNAL_KINDS
}

export const LIAISON_ALLOWED_SIGNAL_KINDS: Record<string, true> = {
  'decision-requested': true,
  'decision-answered': true,
  'decision-corrected': true,
  'liaison-directive': true,
  'orchestrator-report': true,
  'user-messaged-orchestrator': true,
  'rule-changed': true,
  'liaison-changed': true,
  ...LIAISON_PIPELINE_SIGNAL_KINDS
}
