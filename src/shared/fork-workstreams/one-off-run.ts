import type {
  EvidenceGateCheck,
  PipelineDefinition,
  PipelineLibraryEntry,
  PipelineStage
} from './workstream-pipeline-types'
import { isDecisionWaitingOnYou } from './workstream-questions'
import type { Workstream } from './workstream-types'
import type { OneOffPipelineBlock } from './one-off-run-contract'

export const WORKSTREAM_ONE_OFF_RUNS_RUNTIME_CAPABILITY = 'workstream-one-off-runs.v1' as const

const GIT_ONLY_GATE_CHECKS: readonly EvidenceGateCheck[] = [
  'fails-at-base-passes-now',
  'draft-pr-open'
]

/** Whether the record is a one-off pipeline run rather than an ordinary workstream. */
export function isOneOffWorkstream(w: Pick<Workstream, 'oneOff'>): boolean {
  return w.oneOff != null
}

function gateNeedsGit(stage: PipelineStage): boolean {
  return stage.gate.kind === 'evidence' && GIT_ONLY_GATE_CHECKS.includes(stage.gate.check)
}

/** Whether any stage gate checks something only a git worktree can answer. */
export function pipelineNeedsGit(def: PipelineDefinition): boolean {
  return def.stages.some(gateNeedsGit)
}

/** Why a library pipeline cannot start a one-off run here; null when it can. */
export function oneOffPipelineBlock(
  entry: PipelineLibraryEntry,
  isFolder: boolean
): OneOffPipelineBlock | null {
  if (!entry.valid || entry.definition === null) {
    return 'invalid'
  }
  return isFolder && pipelineNeedsGit(entry.definition) ? 'needs-git' : null
}

/** The user-facing reason a blocked pipeline is disabled in the picker. */
export function oneOffPipelineBlockReason(
  block: OneOffPipelineBlock,
  def: PipelineDefinition | null
): string {
  if (block === 'invalid') {
    return 'Fix this pipeline in Settings › Pipelines'
  }
  const usesBaseCheck =
    def?.stages.some(
      (stage) => stage.gate.kind === 'evidence' && stage.gate.check === 'fails-at-base-passes-now'
    ) ?? false
  return usesBaseCheck ? 'needs git (base-commit check)' : 'needs git (draft PR gate)'
}

/** Decisions in front of the user on this run; the row badge and the CLI share it. */
export function oneOffWaitingDecisionCount(w: Pick<Workstream, 'decisions'>): number {
  return (w.decisions ?? []).filter(isDecisionWaitingOnYou).length
}
