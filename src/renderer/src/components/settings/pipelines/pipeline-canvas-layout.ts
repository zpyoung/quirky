import type React from 'react'
import type {
  PipelineStage,
  StageCast,
  StageGate,
  StageSkipCondition
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'

export const CENTER_Y = 170
export const PANEL_HALF_H = 82
export const NODE_W = 140
export const NODE_H = 46
export const DIAMOND_HALF_W = 54
export const DIAMOND_HALF_H = 26

export type PipelineStageLayout = {
  stage: PipelineStage
  index: number
  stageX: number
  panelW: number
  prevOutX: number
  prevExitLabel: string
  entryX: number
  exitX: number
  diamondX: number
}

export type PipelineCanvasLayout = {
  briefX: number
  briefW: number
  stageLayouts: PipelineStageLayout[]
  prevOutX: number
  prevExitLabel: string
  doneX: number
  totalWidth: number
  totalHeight: number
}

export function computePipelineCanvasLayout(
  stages: readonly PipelineStage[]
): PipelineCanvasLayout {
  const briefX = 24
  const briefW = 64
  let prevOutX = briefX + briefW
  let stageX = prevOutX + 56
  let prevExitLabel = ''

  const stageLayouts = stages.map((stage, index) => {
    const isCheckThenFix = stage.rounds?.mode === 'check-then-fix'
    const panelW = isCheckThenFix ? 344 : 176
    const entryX = panelW > 200 ? stageX + 16 : stageX + 18
    const exitX = isCheckThenFix ? stageX + panelW - 16 : entryX + NODE_W
    const diamondX = stageX + panelW + 72
    const item: PipelineStageLayout = {
      stage,
      index,
      stageX,
      panelW,
      prevOutX,
      prevExitLabel,
      entryX,
      exitX,
      diamondX
    }
    prevOutX = diamondX + DIAMOND_HALF_W
    prevExitLabel = stage.handoffApproval ? 'Yes · handoff approval' : 'Yes'
    stageX = diamondX + DIAMOND_HALF_W + 68
    return item
  })

  const doneX = stageLayouts.length > 0 ? stageX - 8 : briefX + briefW + 72
  return {
    briefX,
    briefW,
    stageLayouts,
    prevOutX,
    prevExitLabel,
    doneX,
    totalWidth: doneX + 88,
    totalHeight: 340
  }
}

export function truncateLabel(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

export function castShortLabel(cast: StageCast | null): string {
  if (!cast) {
    return 'DEFAULT AGENT'
  }
  const suffix = cast.fallbacks.length > 0 ? ` +${cast.fallbacks.length}` : ''
  if (cast.primary.kind === 'rule') {
    return `RULE · ${cast.primary.rule.toUpperCase()}${suffix}`
  }
  const modelPart = cast.primary.model ? ` · ${cast.primary.model}` : ''
  return `${cast.primary.agent.toUpperCase()}${modelPart.toUpperCase()}${suffix}`
}

export function gateShortLabel(gate: StageGate): string {
  if (gate.kind === 'evidence') {
    switch (gate.check) {
      case 'test-fails-now':
        return 'Fails now?'
      case 'fails-at-base-passes-now':
        return 'Fails at base?'
      case 'tests-pass':
        return 'Tests pass?'
      case 'draft-pr-open':
        return 'Draft PR open?'
      case 'shell':
        return 'Shell passes?'
    }
  }
  switch (gate.kind) {
    case 'approval':
      return 'You approve?'
    case 'reviewer':
      return 'Verdict PASS?'
    case 'orchestrator':
      return 'Says done?'
  }
}

export function gateStrokeColor(kind: StageGate['kind']): string {
  switch (kind) {
    case 'evidence':
      return 'var(--primary)'
    case 'approval':
      return 'var(--agent-question)'
    case 'reviewer':
      return 'var(--foreground)'
    case 'orchestrator':
      return 'var(--muted-foreground)'
  }
}

export function skipConditionLabel(condition: StageSkipCondition): string {
  switch (condition.kind) {
    case 'diff-lines-lt':
      return `diff < ${condition.lines} lines`
    case 'changed-files-match':
      return `only ${condition.glob}`
    case 'workspace-kind':
      return 'folder workspace'
    case 'shell':
      return 'shell exits 0'
  }
}

export function retryEdgeLabel(stage: PipelineStage): string {
  if (stage.rounds) {
    return `No · ×${stage.rounds.max}`
  }
  if (stage.gate.kind === 'evidence') {
    return `No · ×${stage.gate.attempts}`
  }
  return 'No · retry'
}

export function pillWidth(label: string): number {
  return Math.max(32, label.length * 5.8 + 16)
}

export function handleInteractiveKeyDown(event: React.KeyboardEvent, action: () => void): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    event.stopPropagation()
    action()
  }
}
