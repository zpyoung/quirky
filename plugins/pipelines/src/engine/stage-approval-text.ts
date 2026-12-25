import type { PipelineStage } from '../domain/pipeline-schema'
import type { PipelineRunRecord, StageDecisionKind } from './run-state'

const PROMPT_LINE_MAX = 300
const NOTE_MAX = 1200

/** Card title for a stage decision; approval kinds read as a sentence for the owner. */
export function stageDecisionTitle(stage: PipelineStage, kind: StageDecisionKind): string {
  if (kind === 'stage-approval') {
    return `${stage.name} is waiting for your approval`
  }
  if (kind === 'handoff-approval') {
    return `${stage.name} is done and waiting for your approval to hand off`
  }
  if (kind === 'rechecks-exhausted') {
    return `${stage.name} can't pass while earlier work keeps changing`
  }
  return `${stage.name}: ${kind}`
}

function sentence(text: string, max: number): string {
  const clipped = text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
  return /[.!?…]$/.test(clipped) ? clipped : `${clipped}.`
}

function listNames(names: readonly string[]): string {
  if (names.length <= 1) {
    return names.join('')
  }
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/**
 * Card body for an owner approval: what the stage was asked to do, what its agent reported, and what
 * Approve and Send back each lead to. Uses only what the run records, so a stage with no note says so.
 */
export function stageApprovalBody(
  run: PipelineRunRecord,
  stage: PipelineStage,
  gateReason: string | null
): string {
  const lines: string[] = []
  if (gateReason) {
    lines.push(sentence(gateReason, NOTE_MAX))
  }
  const task = stage.prompt?.trim().split('\n')[0]?.trim()
  if (task) {
    lines.push(`What ${stage.name} was asked to do: ${sentence(task, PROMPT_LINE_MAX)}`)
  }
  const note = run.stages[stage.id]?.handoffNote?.trim()
  lines.push(
    note
      ? `What it reported: ${sentence(note, NOTE_MAX)}`
      : 'Its agent left no summary, so open the workstream to see what it did.'
  )
  const index = run.definition.stages.findIndex((s) => s.id === stage.id)
  const later = run.definition.stages.slice(index + 1).map((s) => s.name)
  const [next, ...rest] = later
  if (next === undefined) {
    lines.push(`If you approve, ${run.pipelineName} finishes.`)
  } else if (rest.length === 0) {
    lines.push(`If you approve, ${next} starts next.`)
  } else {
    lines.push(`If you approve, ${next} starts next, then ${listNames(rest)}.`)
  }
  lines.push(`Send back keeps it in ${stage.name}.`)
  return lines.join('\n')
}
