import { Check, ChevronRight, SkipForward } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import {
  effectiveAttempts,
  effectiveRoundCap
} from '../../../../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  EvidenceGateCheck,
  PipelineRun,
  PipelineStage,
  StageRunState
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'

const K = 'components.fork-workstreams.pipelines.dashboard'

export type Tone = 'ok' | 'warn' | 'bad' | 'active' | 'muted'

export function ToneBadge({
  tone,
  testId,
  children
}: {
  tone: Tone
  testId?: string
  children: React.ReactNode
}): React.JSX.Element {
  const dotClass =
    tone === 'ok'
      ? 'bg-status-success'
      : tone === 'warn'
        ? 'bg-status-warning'
        : tone === 'active'
          ? 'bg-primary'
          : null
  return (
    <Badge data-testid={testId} variant={tone === 'bad' ? 'destructive' : 'outline'}>
      {dotClass ? (
        <span aria-hidden="true" className={cn('size-1.5 rounded-full', dotClass)} />
      ) : null}
      {children}
    </Badge>
  )
}

const EVIDENCE_GATE_COPY: Record<EvidenceGateCheck, [string, string]> = {
  'test-fails-now': [`${K}.gateTestFailsNow`, 'Failing test at base'],
  'fails-at-base-passes-now': [`${K}.gateFailsAtBasePassesNow`, 'Fails at base, passes now'],
  'tests-pass': [`${K}.gateTestsPass`, 'Tests pass'],
  'draft-pr-open': [`${K}.gateDraftPrOpen`, 'Draft PR open'],
  shell: [`${K}.gateShell`, 'Command check']
}

export function stageGateLabel(stage: PipelineStage): string {
  if (stage.gate.kind === 'evidence') {
    const [key, fallback] = EVIDENCE_GATE_COPY[stage.gate.check]
    return translate(key, fallback)
  }
  switch (stage.gate.kind) {
    case 'reviewer':
      return translate(`${K}.gateReviewer`, 'Reviewer verdict')
    case 'approval':
      return translate(`${K}.gateApproval`, 'Your approval')
    case 'orchestrator':
      return translate(`${K}.gateOrchestrator`, "Orchestrator's word")
  }
}

export function hasGateFailure(state: StageRunState): boolean {
  return state.gateResults.some(
    (r) =>
      r.status === 'failed' ||
      r.status === 'check-error' ||
      r.status === 'commit-first' ||
      r.status === 'member-busy'
  )
}

function passedStageBadgeText(stage: PipelineStage, state: StageRunState): string {
  if (state.passedBy === 'approved') {
    return translate(`${K}.stagePassedApproved`, 'approved by you')
  }
  if (state.passedBy === 'accepted') {
    return translate(`${K}.stagePassedAccepted`, 'accepted')
  }
  if (stage.rounds) {
    return translate(`${K}.stagePassedRounds`, '{{count}} rounds · PASS', {
      count: Math.max(1, state.rounds.length || state.round)
    })
  }
  if (stage.gate.kind === 'evidence') {
    if (stage.gate.check === 'test-fails-now') {
      return translate(`${K}.stagePassedFailingTest`, 'failing test ✓')
    }
    if (stage.gate.check === 'fails-at-base-passes-now') {
      return translate(`${K}.stagePassedTestPasses`, 'test passes ✓')
    }
    if (stage.gate.check === 'draft-pr-open') {
      return translate(`${K}.stagePassedPrOpen`, 'PR open ✓')
    }
  }
  return translate(`${K}.stagePassedDefault`, 'passed ✓')
}

function stagePillMeta(
  stage: PipelineStage,
  state: StageRunState,
  isCurrent: boolean
): { text: string; tone: Tone } {
  if (state.status === 'passed') {
    return { text: passedStageBadgeText(stage, state), tone: 'ok' }
  }
  if (state.status === 'skipped') {
    const text = state.skipReason
      ? translate(`${K}.stageSkippedWithReason`, 'skipped: {{reason}}', {
          reason: state.skipReason
        })
      : translate(`${K}.stageSkippedBy`, 'skipped by {{who}}', { who: state.skippedBy ?? 'user' })
    return { text, tone: 'muted' }
  }
  if (state.status === 'waiting-on-you') {
    return {
      text: stage.interactive
        ? translate(`${K}.stageWaitingInteractive`, 'with you')
        : translate(`${K}.stageWaitingApproval`, 'needs your approval'),
      tone: 'warn'
    }
  }
  if (state.status === 'checking-gate') {
    return { text: translate(`${K}.stageCheckingGate`, 'checking gate…'), tone: 'active' }
  }
  if (state.status === 'open' || state.status === 'in-round' || isCurrent) {
    if (hasGateFailure(state)) {
      return {
        text: translate(`${K}.stageAttemptOf`, 'attempt {{attempt}} of {{max}}', {
          attempt: state.attempts,
          max: effectiveAttempts(stage, state)
        }),
        tone: 'bad'
      }
    }
    if (stage.rounds) {
      return {
        text: translate(`${K}.stageRoundOf`, 'round {{round}} of {{max}}', {
          round: Math.max(1, state.round),
          max: effectiveRoundCap(stage, state)
        }),
        tone: 'active'
      }
    }
    if (state.attempts > 0) {
      return {
        text: translate(`${K}.stageAttemptOf`, 'attempt {{attempt}} of {{max}}', {
          attempt: state.attempts,
          max: effectiveAttempts(stage, state)
        }),
        tone: 'active'
      }
    }
    return {
      text: translate(`${K}.stageWaitingGate`, 'gate: {{gate}}', { gate: stageGateLabel(stage) }),
      tone: 'active'
    }
  }
  if (stage.rounds) {
    return {
      text: translate(`${K}.stageWaitingUpToRounds`, 'up to {{count}} rounds', {
        count: stage.rounds.max
      }),
      tone: 'muted'
    }
  }
  return {
    text: translate(`${K}.stageWaitingGate`, 'gate: {{gate}}', { gate: stageGateLabel(stage) }),
    tone: 'muted'
  }
}

function StageStatusDot({
  status,
  failed
}: {
  status: StageRunState['status']
  failed: boolean
}): React.JSX.Element {
  if (status === 'passed') {
    return (
      <span
        aria-hidden="true"
        className="flex size-4 shrink-0 items-center justify-center rounded-full bg-agent-done/15 text-agent-done-text"
      >
        <Check className="size-2.5" />
      </span>
    )
  }
  if (status === 'skipped') {
    return (
      <span
        aria-hidden="true"
        className="flex size-4 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
      >
        <SkipForward className="size-2.5" />
      </span>
    )
  }
  if (status === 'waiting-on-you') {
    return <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full bg-agent-question" />
  }
  if (status === 'open' || status === 'in-round' || status === 'checking-gate') {
    return (
      <span
        aria-hidden="true"
        className={cn(
          'size-2.5 shrink-0 rounded-full',
          failed ? 'bg-agent-failed' : 'bg-agent-working'
        )}
      />
    )
  }
  return (
    <span
      aria-hidden="true"
      className="size-2.5 shrink-0 rounded-full border border-muted-foreground/40"
    />
  )
}

/** Interactive stage list rows with status dots, progress pills, and drill-down triggers. */
export function PipelineStageList({
  run,
  onSelectStage
}: {
  run: PipelineRun
  onSelectStage: (stageId: string) => void
}): React.JSX.Element {
  return (
    <ul data-testid="pipeline-stage-list" className="divide-y divide-border">
      {run.definition.stages.map((stage) => {
        const state = run.stages[stage.id]
        if (!state) {
          return null
        }
        const isCurrent = run.currentStageId === stage.id
        const meta = stagePillMeta(stage, state, isCurrent)
        return (
          <li key={stage.id}>
            <button
              type="button"
              data-testid={`pipeline-stage-${stage.id}`}
              data-stage-status={state.status}
              onClick={() => onSelectStage(stage.id)}
              className={cn(
                'flex w-full cursor-pointer items-center gap-2.5 rounded-md px-1.5 py-1.5 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                isCurrent && 'bg-accent/50'
              )}
            >
              <StageStatusDot status={state.status} failed={isCurrent && hasGateFailure(state)} />
              <span
                className={cn(
                  'min-w-0 flex-1 truncate',
                  isCurrent && 'font-semibold text-foreground',
                  state.status === 'waiting' && 'text-muted-foreground',
                  state.status === 'skipped' && 'text-muted-foreground line-through'
                )}
              >
                {stage.name}
              </span>
              <ToneBadge tone={meta.tone}>{meta.text}</ToneBadge>
              <ChevronRight
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
            </button>
          </li>
        )
      })}
    </ul>
  )
}
