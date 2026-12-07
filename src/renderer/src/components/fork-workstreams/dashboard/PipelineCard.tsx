import { useState } from 'react'
import { AlertTriangle, Check, ChevronRight, Clock, Play, SkipForward } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  selectCurrentPipelineStage,
  selectWorkstreamHomeHostId,
  type WorkstreamStageSummary
} from '@/fork-workstreams/workstream-selectors'
import {
  selectLatestNonSkippedHandoff,
  selectStageDecisions,
  selectStageStuckSummary
} from '@/fork-workstreams/workstreams-slice'
import { translate } from '@/i18n/i18n'
import { openStructuredAgentSessionProvisionalTab } from '@/lib/structured-agent-session-launch-surface'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import { formatAgentTypeLabel } from '../../../../../shared/agent-type-label'
import { LOCAL_EXECUTION_HOST_ID, parseExecutionHostId } from '../../../../../shared/execution-host'
import { effectiveAttempts, effectiveRoundCap } from '../../../../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  CastRule,
  CastSelector,
  EvidenceGateCheck,
  MemberGateCheckResult,
  PipelineRun,
  PipelineStage,
  StageRunState,
  StageSessionBinding
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import { isTuiAgent } from '../../../../../shared/tui-agent-config'
import { activateWorkspaceKey } from '../workstream-context-docs'
import { workspaceIdFromKey } from '../workstream-sidebar-rows'

const K = 'components.fork-workstreams.pipelines.dashboard'

type Tone = 'ok' | 'warn' | 'bad' | 'active' | 'muted'

function ToneBadge({ tone, testId, children }: { tone: Tone; testId?: string; children: React.ReactNode }): React.JSX.Element {
  const dotClass = tone === 'ok' ? 'bg-status-success' : tone === 'warn' ? 'bg-status-warning' : tone === 'active' ? 'bg-primary' : null
  return (
    <Badge data-testid={testId} variant={tone === 'bad' ? 'destructive' : 'outline'}>
      {dotClass ? <span aria-hidden="true" className={cn('size-1.5 rounded-full', dotClass)} /> : null}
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

const CAST_RULE_COPY: Record<CastRule, [string, string]> = {
  'different-family': [`${K}.castRuleDifferentFamily`, 'different family from authors'],
  'cheap-tier': [`${K}.castRuleCheapTier`, 'cheap tier'],
  'strong-tier': [`${K}.castRuleStrongTier`, 'strong tier'],
  any: [`${K}.castRuleAny`, 'any enabled agent']
}

function formatClockTime(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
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

function selectorSummary(selector: CastSelector): string {
  if (selector.kind === 'agent') {
    return [formatAgentTypeLabel(selector.agent), selector.model, selector.effort].filter(Boolean).join(' · ')
  }
  const [key, fallback] = CAST_RULE_COPY[selector.rule]
  return translate(key, fallback)
}

function hasGateFailure(state: StageRunState): boolean {
  return state.gateResults.some(
    (r) => r.status === 'failed' || r.status === 'check-error' || r.status === 'commit-first' || r.status === 'member-busy'
  )
}

function isDegradedGate(workstream: Workstream, stage: PipelineStage, state: StageRunState): boolean {
  if (state.gateResults.some((r) => r.status === 'not-applicable')) { return true }
  return selectStageDecisions(workstream, stage.id).some(
    (d) => d.state !== 'settled' && d.stage?.kind === 'stage-approval' && d.stage.degradedFrom.length > 0
  )
}

function passedStageBadgeText(stage: PipelineStage, state: StageRunState): string {
  if (state.passedBy === 'approved') { return translate(`${K}.stagePassedApproved`, 'approved by you') }
  if (state.passedBy === 'accepted') { return translate(`${K}.stagePassedAccepted`, 'accepted') }
  if (stage.rounds) {
    return translate(`${K}.stagePassedRounds`, '{{count}} rounds · PASS', {
      count: Math.max(1, state.rounds.length || state.round)
    })
  }
  if (stage.gate.kind === 'evidence') {
    if (stage.gate.check === 'test-fails-now') { return translate(`${K}.stagePassedFailingTest`, 'failing test ✓') }
    if (stage.gate.check === 'fails-at-base-passes-now') { return translate(`${K}.stagePassedTestPasses`, 'test passes ✓') }
    if (stage.gate.check === 'draft-pr-open') { return translate(`${K}.stagePassedPrOpen`, 'PR open ✓') }
  }
  return translate(`${K}.stagePassedDefault`, 'passed ✓')
}

function stagePillMeta(stage: PipelineStage, state: StageRunState, isCurrent: boolean): { text: string; tone: Tone } {
  if (state.status === 'passed') { return { text: passedStageBadgeText(stage, state), tone: 'ok' } }
  if (state.status === 'skipped') {
    const text = state.skipReason
      ? translate(`${K}.stageSkippedWithReason`, 'skipped: {{reason}}', { reason: state.skipReason })
      : translate(`${K}.stageSkippedBy`, 'skipped by {{who}}', { who: state.skippedBy ?? 'user' })
    return { text, tone: 'muted' }
  }
  if (state.status === 'waiting-on-you') {
    return {
      text: stage.interactive ? translate(`${K}.stageWaitingInteractive`, 'with you') : translate(`${K}.stageWaitingApproval`, 'needs your approval'),
      tone: 'warn'
    }
  }
  if (state.status === 'checking-gate') { return { text: translate(`${K}.stageCheckingGate`, 'checking gate…'), tone: 'active' } }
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
    return { text: translate(`${K}.stageWaitingGate`, 'gate: {{gate}}', { gate: stageGateLabel(stage) }), tone: 'active' }
  }
  if (stage.rounds) {
    return { text: translate(`${K}.stageWaitingUpToRounds`, 'up to {{count}} rounds', { count: stage.rounds.max }), tone: 'muted' }
  }
  return { text: translate(`${K}.stageWaitingGate`, 'gate: {{gate}}', { gate: stageGateLabel(stage) }), tone: 'muted' }
}

function StageStatusDot({ status, failed }: { status: StageRunState['status']; failed: boolean }): React.JSX.Element {
  if (status === 'passed') {
    return (
      <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center rounded-full bg-agent-done/15 text-agent-done-text">
        <Check className="size-2.5" />
      </span>
    )
  }
  if (status === 'skipped') {
    return (
      <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <SkipForward className="size-2.5" />
      </span>
    )
  }
  if (status === 'waiting-on-you') { return <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full bg-agent-question" /> }
  if (status === 'open' || status === 'in-round' || status === 'checking-gate') {
    return <span aria-hidden="true" className={cn('size-2.5 shrink-0 rounded-full', failed ? 'bg-agent-failed' : 'bg-agent-working')} />
  }
  return <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full border border-muted-foreground/40" />
}

function CastLines({ stage, state }: { stage: PipelineStage; state: StageRunState }): React.JSX.Element {
  const byRole = new Map<StageSessionBinding['role'], StageSessionBinding>()
  for (const binding of state.sessions) {
    const existing = byRole.get(binding.role)
    if (!existing || binding.endedAt === null || existing.endedAt !== null) { byRole.set(binding.role, binding) }
  }
  const entries = [...byRole.values()]
  if (entries.length > 0) {
    return (
      <div data-testid="pipeline-cast-line" className="space-y-0.5 text-xs text-muted-foreground">
        {entries.map((b) => {
          const roleSkill = b.role === 'check' ? (stage.rounds?.check?.skill ?? stage.skill) : b.role === 'fix' ? (stage.rounds?.fix?.skill ?? stage.skill) : (stage.rounds?.agent?.skill ?? stage.skill)
          const roleLabel = b.role === 'check' ? translate(`${K}.castChecking`, 'Checking:') : b.role === 'fix' ? translate(`${K}.castFixing`, 'Fixing:') : translate(`${K}.castWorking`, 'Working:')
          const modelBits = [formatAgentTypeLabel(b.agent), b.model].filter(Boolean).join(' · ')
          const reasonPart = b.castReason ? ` (${b.castReason})` : ''
          const skillPart = roleSkill ? ` ${translate(`${K}.castWithSkill`, 'with {{skill}}', { skill: roleSkill })}` : ''
          return <div key={b.sessionId}>{`${roleLabel} ${modelBits}${reasonPart}${skillPart}`}</div>
        })}
      </div>
    )
  }
  const configured = stage.cast
    ? selectorSummary(stage.cast.primary)
    : stage.rounds?.check?.cast
      ? `${translate(`${K}.castChecking`, 'Checking:')} ${selectorSummary(stage.rounds.check.cast.primary)}`
      : translate(`${K}.castDefaultAgent`, 'workstream default worker')
  const skillPart = stage.skill ? ` ${translate(`${K}.castWithSkill`, 'with {{skill}}', { skill: stage.skill })}` : ''
  return (
    <div data-testid="pipeline-cast-line" className="text-xs text-muted-foreground">
      {translate(`${K}.castConfigured`, 'Cast:')} <span className="font-medium text-foreground">{configured}</span>
      {skillPart}
    </div>
  )
}

function GateBadge({ workstream, stage, state }: { workstream: Workstream; stage: PipelineStage; state: StageRunState }): React.JSX.Element {
  const baseLabel = stageGateLabel(stage)
  let label = baseLabel
  let tone: Tone = 'active'
  if (isDegradedGate(workstream, stage, state)) {
    label = translate(`${K}.gateFolderDegraded`, '{{gate}} → your approval', { gate: baseLabel })
    tone = 'warn'
  } else if (hasGateFailure(state)) {
    label = translate(`${K}.gateNotMet`, '{{gate}}: not met', { gate: baseLabel })
    tone = 'bad'
  } else if (stage.interactive) {
    const outputs = stage.outputs.map((o) => o.path).join(', ')
    label = outputs ? `${translate(`${K}.gateOutputsExist`, '{{outputs}} exists', { outputs })} · ${baseLabel}` : baseLabel
    tone = 'warn'
  } else if (stage.gate.kind === 'reviewer') {
    const latest = state.verdicts.at(-1)
    if (latest?.status === 'pass') {
      label = translate(`${K}.gateReviewerPass`, 'Reviewer verdict: PASS')
      tone = 'ok'
    } else if (latest?.status === 'fail') {
      label = translate(`${K}.gateReviewerFail`, 'Reviewer verdict: NEEDS_FIXES')
      tone = 'warn'
    }
  } else if (stage.gate.kind === 'approval') {
    tone = state.status === 'waiting-on-you' ? 'warn' : 'active'
    if (stage.handoffApproval) { label = `${baseLabel} · ${translate(`${K}.gateHandoffNeedsApproval`, 'handoff needs approval')}` }
  }
  return <ToneBadge tone={tone} testId="pipeline-gate-badge">{label}</ToneBadge>
}

function GateFailedCallout({ stage, state }: { stage: PipelineStage; state: StageRunState }): React.JSX.Element | null {
  const failures = state.gateResults.filter(
    (r) => r.status === 'failed' || r.status === 'check-error' || r.status === 'commit-first' || r.status === 'member-busy'
  )
  if (failures.length === 0) { return null }
  return (
    <div role="status" data-testid="pipeline-gate-failed-banner" className="space-y-1.5 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
      <div className="flex items-center gap-1.5 font-medium">
        <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
        {translate(`${K}.gateFailedAttempt`, 'Attempt {{attempt}} of {{max}}', { attempt: state.attempts, max: effectiveAttempts(stage, state) })}
      </div>
      {failures.map((result: MemberGateCheckResult) => (
        <div key={`${result.hostId}:${result.memberKey}`} className="space-y-1 text-foreground">
          <div><span className="font-mono font-medium">{result.memberKey}</span>: {result.summary}</div>
          {result.outputTail ? (
            <pre className="scrollbar-sleek max-h-24 overflow-auto rounded border border-border bg-code-background p-2 font-mono text-2xs text-foreground">{result.outputTail}</pre>
          ) : null}
        </div>
      ))}
      <div className="text-muted-foreground">{translate(`${K}.gateFailedMoreInfo`, 'Sent back to the orchestrator with the failure output.')}</div>
    </div>
  )
}

function InteractiveControls({ workstream, summary }: { workstream: Workstream; summary: WorkstreamStageSummary }): React.JSX.Element {
  const { stage, state } = summary
  const [advancing, setAdvancing] = useState(false)
  const [advanceMessage, setAdvanceMessage] = useState<string | null>(null)
  const homeHostId = useAppStore((s) => selectWorkstreamHomeHostId(s, workstream))
  const runWorkstreamMutation = useAppStore((s) => s.runWorkstreamMutation)

  const openSession = (): void => {
    const binding = state.sessions.findLast((c) => c.role === 'work' && !c.endedAt) ?? state.sessions.findLast((c) => c.role === 'work')
    activateWorkspaceKey(workstream.home.workspaceKey, homeHostId)
    if (binding && isTuiAgent(binding.agent)) {
      const parsedHost = parseExecutionHostId(homeHostId)
      openStructuredAgentSessionProvisionalTab({
        worktreeId: workspaceIdFromKey(workstream.home.workspaceKey),
        executionHostId: parsedHost?.id ?? LOCAL_EXECUTION_HOST_ID,
        sessionId: binding.sessionId,
        agent: binding.agent
      })
    }
  }

  const askAdvance = async (): Promise<void> => {
    setAdvancing(true)
    setAdvanceMessage(null)
    try {
      const result = await runWorkstreamMutation(workstream.id, 'stageAdvance', { id: workstream.id, stageId: stage.id })
      if (result.outcome === 'missing-outputs') {
        setAdvanceMessage(translate(`${K}.advanceMissingOutputs`, 'Missing declared outputs: {{outputs}}', { outputs: result.missingOutputs.map((o) => o.path).join(', ') }))
      } else if (result.outcome === 'gate-failed') {
        setAdvanceMessage(result.gateResults.map((e) => e.summary).join(' · ') || translate(`${K}.advanceGateFailed`, 'Gate did not pass yet.'))
      }
    } catch (error) {
      setAdvanceMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setAdvancing(false)
    }
  }

  return (
    <div className="space-y-2 pt-1">
      <p className="text-xs text-muted-foreground">{translate(`${K}.interactiveWaiting`, 'Session open in the workstream folder and waiting for you.')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" data-testid="pipeline-open-session-btn" onClick={openSession}>
          <Play aria-hidden="true" />
          {translate(`${K}.openStageSession`, 'Open {{stage}} session', { stage: stage.name.toLowerCase() })}
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={advancing} data-testid="pipeline-ask-advance-btn" onClick={() => void askAdvance()}>
          {advancing ? translate(`${K}.advancing`, 'Checking…') : translate(`${K}.askToAdvance`, 'Ask to advance')}
        </Button>
      </div>
      {advanceMessage ? <p role="alert" className="text-xs text-destructive">{advanceMessage}</p> : null}
    </div>
  )
}

function CurrentStagePanel({ workstream, summary }: { workstream: Workstream; summary: WorkstreamStageSummary }): React.JSX.Element {
  const { run, stage, state } = summary
  const openStageDetail = useAppStore((s) => s.openStageDetail)
  const stuck = selectStageStuckSummary(workstream, summary)
  const degraded = isDegradedGate(workstream, stage, state)
  const latestHandoff = selectLatestNonSkippedHandoff(run, stage.id)
  const cap = stage.rounds ? effectiveRoundCap(stage, state) : null

  return (
    <div data-testid="pipeline-current-stage" className="space-y-2 rounded-lg border border-border bg-background/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-medium">
          {stage.name}
          {stage.rounds && cap ? (
            <span className="ml-1.5 text-xs font-normal text-muted-foreground">
              · {translate(`${K}.stageRoundOf`, 'round {{round}} of {{max}}', { round: Math.max(1, state.round), max: cap })}
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-muted-foreground">{translate(`${K}.gateLabel`, 'Gate')}</span>
          <GateBadge workstream={workstream} stage={stage} state={state} />
        </div>
      </div>

      {degraded ? (
        <div role="status" data-testid="pipeline-folder-degraded-banner" className="rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-xs text-status-warning-foreground">
          {translate(`${K}.folderDegradedCallout`, "This gate doesn't apply here (folder workspace or unsupported remote host). It became an approval decision instead; your standing rules can settle it.")}
        </div>
      ) : null}

      <GateFailedCallout stage={stage} state={state} />

      {stuck ? (
        <div role="status" data-testid="pipeline-stuck-banner" className="space-y-1 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 font-medium text-destructive">
            <span className="inline-flex items-center gap-1.5"><Clock className="size-3.5 shrink-0" aria-hidden="true" />{translate(`${K}.stuckTitle`, 'Stage session stuck')}</span>
            <span className="text-muted-foreground">{translate(`${K}.stuckSince`, 'Since {{time}}', { time: formatClockTime(stuck.since) })}</span>
          </div>
          <div className="text-foreground">{stuck.summary}</div>
          <div className="text-muted-foreground">
            {translate(`${K}.stuckRelaunches`, 'Orchestrator relaunches: {{count}} of {{max}}', { count: stuck.relaunches, max: stuck.maxRelaunches })} ·{' '}
            {stuck.fromDecision ? translate(`${K}.stuckWaitingDecision`, 'Waiting for your decision.') : translate(`${K}.stuckOrchestratorNotified`, 'Orchestrator notified.')}
          </div>
        </div>
      ) : null}

      {run.orchestratorUnresponsiveSince ? (
        <div role="status" data-testid="pipeline-orchestrator-waiting-banner" className="space-y-1 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs">
          <div className="flex items-center gap-1.5 font-medium text-destructive"><AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />{translate(`${K}.waitingOrchestratorTitle`, 'Waiting on the orchestrator')}</div>
          <div className="text-foreground">{translate(`${K}.waitingOrchestratorBody`, 'The orchestrator has not acknowledged stage events since {{time}}. Quirky re-woke it.', { time: formatClockTime(run.orchestratorUnresponsiveSince) })}</div>
        </div>
      ) : null}

      <CastLines stage={stage} state={state} />
      {stage.interactive && state.status !== 'passed' && state.status !== 'skipped' ? <InteractiveControls workstream={workstream} summary={summary} /> : null}

      {latestHandoff ? (
        <div>
          <button type="button" data-testid="pipeline-handoff-link" onClick={() => openStageDetail(workstream.id, latestHandoff.stage.id)} className="cursor-pointer text-xs text-primary underline-offset-4 hover:underline">
            {translate(`${K}.handoffFrom`, 'Handoff from {{stage}} →', { stage: latestHandoff.stage.name })}
          </button>
        </div>
      ) : null}
    </div>
  )
}

/** Pipeline progress card on the workstream dashboard: stages, current stage gate, cast, handoff, and stuck states. */
export function PipelineCard({ workstream }: { workstream: Workstream }): React.JSX.Element | null {
  const run: PipelineRun | null | undefined = workstream.pipelineRun
  const openStageDetail = useAppStore((s) => s.openStageDetail)
  if (!run) { return null }
  const currentSummary = selectCurrentPipelineStage(workstream)

  return (
    <Card data-testid="pipeline-card">
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <CardTitle>{translate(`${K}.cardTitle`, 'Pipeline · {{name}}', { name: run.definition.name })}</CardTitle>
          {run.status === 'completed' ? (
            <ToneBadge tone="ok">{translate(`${K}.statusCompleted`, 'Completed')}</ToneBadge>
          ) : run.status === 'stopped' ? (
            <Badge variant="destructive">{translate(`${K}.statusStopped`, 'Stopped')}</Badge>
          ) : null}
        </div>
      </CardHeader>
      <CardContent>
        <div className="space-y-3">
          <ul data-testid="pipeline-stage-list" className="divide-y divide-border">
            {run.definition.stages.map((stage) => {
              const state = run.stages[stage.id]
              if (!state) { return null }
              const isCurrent = run.currentStageId === stage.id
              const meta = stagePillMeta(stage, state, isCurrent)
              return (
                <li key={stage.id}>
                  <button
                    type="button"
                    data-testid={`pipeline-stage-${stage.id}`}
                    data-stage-status={state.status}
                    onClick={() => openStageDetail(workstream.id, stage.id)}
                    className={cn(
                      'flex w-full cursor-pointer items-center gap-2.5 rounded-md px-1.5 py-1.5 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      isCurrent && 'bg-accent/50'
                    )}
                  >
                    <StageStatusDot status={state.status} failed={isCurrent && hasGateFailure(state)} />
                    <span className={cn('min-w-0 flex-1 truncate', isCurrent && 'font-semibold text-foreground', state.status === 'waiting' && 'text-muted-foreground', state.status === 'skipped' && 'text-muted-foreground line-through')}>
                      {stage.name}
                    </span>
                    <ToneBadge tone={meta.tone}>{meta.text}</ToneBadge>
                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  </button>
                </li>
              )
            })}
          </ul>
          {currentSummary && run.status !== 'completed' ? <CurrentStagePanel workstream={workstream} summary={currentSummary} /> : null}
          {run.status === 'completed' ? (
            <p className="text-xs text-muted-foreground">{translate(`${K}.completedNote`, "Bot and human review after the PR aren't part of this pipeline yet.")}</p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  )
}
