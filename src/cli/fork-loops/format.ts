import { shownAgentQuestion } from '../../shared/fork-loops/adaptive-iteration-detail'
import { adaptiveStatusText, SEE_WHY_IN_AGENTS } from '../../shared/fork-loops/adaptive-loop-text'
import { loopRecoveryOf, waitsCoverPauseDetail } from '../../shared/fork-loops/loop-recovery-text'
import { pauseDetailText } from '../../shared/fork-loops/pause-detail-text'
import { pauseReasonText } from '../../shared/fork-loops/pause-reason-text'
import { adaptiveLoopView, hasUnknownGoal } from '../../shared/fork-loops/adaptive-loop-view'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import { formatAdaptiveLines } from './adaptive-format'
import { formatWorkingAgent } from './agent-format'
import { formatLoopBudgetLines } from './budget-format'
import { formatLatestRace, racingText } from './race-format'
import { formatLoopWaits } from './recovery-format'

function formatDuration(ms: number): string {
  const totalMinutes = Math.floor(ms / 60_000)
  if (totalMinutes < 60) {
    return `${totalMinutes}m`
  }
  return `${Math.floor(totalMinutes / 60)}h ${totalMinutes % 60}m`
}

export function formatLoopStatus(loop: LoopSnapshot): string {
  if (loop.unverifiableSince !== undefined) {
    return 'unverifiable'
  }
  const state =
    loop.state === 'paused' && loop.pauseReason !== undefined
      ? `paused: ${loop.config.adaptive ? pauseReasonText(loop.pauseReason) : loop.pauseReason}`
      : loop.state
  if (state === 'completed' && hasUnknownGoal(loop)) {
    return 'ended, result unknown'
  }
  // `completed` alone would claim that the goal is proven
  const view = adaptiveLoopView(loop, Date.now())
  return view ? `${state} (${adaptiveStatusText(view)})` : state
}

function formatIterations(loop: LoopSnapshot): string {
  const max = loop.config.caps.maxIterations
  return max === undefined ? `${loop.iterationsCompleted}` : `${loop.iterationsCompleted}/${max}`
}

function formatSkippedTicks(loop: LoopSnapshot): string {
  return `${loop.skippedTicks} ${loop.skippedTicks === 1 ? 'tick' : 'ticks'} skipped`
}

export function formatLoopList(loops: LoopSnapshot[]): string {
  if (loops.length === 0) {
    return 'No loops.'
  }
  return loops
    .map((loop) => {
      const racing = racingText(loop)
      return [
        loop.id,
        loop.name,
        loop.preset,
        loop.agents?.builder.agent ?? loop.agent,
        formatLoopStatus(loop),
        `iterations ${formatIterations(loop)}`,
        ...(racing === null ? [] : [racing]),
        ...(loop.skippedTicks > 0 ? [formatSkippedTicks(loop)] : [])
      ].join('  ')
    })
    .join('\n')
}

export function formatLoopDetail(loop: LoopSnapshot, capabilities: readonly string[] = []): string {
  const lines = [
    `${loop.name} (${loop.id})`,
    `Status: ${formatLoopStatus(loop)}`,
    `Preset: ${loop.preset}  Agent: ${loop.agent}  ${loop.config.handoff ? `Handoff: ${loop.config.handoff.policy}` : `Session: ${loop.config.sessionPolicy}`}`,
    ...formatWorkingAgent(loop),
    `Worktree: ${loop.worktreeId}`,
    `Iterations: ${formatIterations(loop)}  Active: ${formatDuration(loop.activeMs)}`,
    ...formatAdaptiveLines(loop, capabilities),
    ...formatLatestRace(loop)
  ]
  if (loop.unverifiableSince !== undefined) {
    lines.push(
      `Host unreachable since ${new Date(loop.unverifiableSince).toISOString()}; the loop is not advancing`
    )
  }
  if (loop.skippedTicks > 0) {
    lines.push(`Ticks skipped: ${loop.skippedTicks}`)
  }
  if (loop.budget) {
    lines.push(...formatLoopBudgetLines(loop.budget))
  } else if (loop.costUsd !== undefined) {
    lines.push(`Cost: $${loop.costUsd.toFixed(2)}`)
  }
  const waits = formatLoopWaits(loop, capabilities)
  lines.push(...waits)
  const pauseDetail = pauseDetailText(loop)
  const isSaid =
    pauseDetail === undefined ||
    waits.some((line) => line.includes(pauseDetail)) ||
    waitsCoverPauseDetail(loopRecoveryOf(loop, capabilities)?.items ?? [], loop)
  if (!isSaid) {
    lines.push(
      `Detail: ${pauseDetail.replace(SEE_WHY_IN_AGENTS, `See why with: quirky loop agents ${loop.id}`)}`
    )
  }
  if (loop.currentIteration !== undefined) {
    lines.push(`Now: iteration ${loop.currentIteration.n} ${loop.currentIteration.phase}`)
  }
  if (loop.nextIterationAt !== undefined) {
    lines.push(`Next iteration: ${new Date(loop.nextIterationAt).toISOString()}`)
  }
  if (loop.pendingQuestion !== undefined) {
    const { kind, text } = loop.pendingQuestion
    lines.push(`Agent ${kind}: ${shownAgentQuestion(loop.config, text)}`)
  }
  if (loop.detached) {
    lines.push('Tab: detached (no open tab)')
  }
  for (const warning of loop.warnings ?? []) {
    lines.push(`Warning: ${describeLoopWarning(warning)}`)
  }
  for (const iteration of loop.recentIterations.slice(-5)) {
    if (loop.config.adaptive) {
      lines.push(`  #${iteration.n}  ${iteration.endReason ?? 'in progress'}`)
      continue
    }
    const check =
      iteration.checkPass === null
        ? 'no check'
        : iteration.checkPass
          ? 'check passed'
          : 'check failed'
    lines.push(`  #${iteration.n}  ${iteration.endReason ?? 'in progress'}  ${check}`)
  }
  return lines.join('\n')
}

const LOOP_WARNING_TEXT: Record<string, string> = {
  'worktree-has-running-loop': 'another loop is already running in this worktree'
}

function describeLoopWarning(warning: string): string {
  return LOOP_WARNING_TEXT[warning] ?? warning
}

export function formatLoopChange(verb: string, loop: LoopSnapshot): string {
  const head = `${verb} loop ${loop.id} (${loop.name}): ${formatLoopStatus(loop)}.`
  const warnings = (loop.warnings ?? []).map(
    (warning) => `Warning: ${describeLoopWarning(warning)}`
  )
  return [head, ...warnings].join('\n')
}
