import { useState } from 'react'
import { SkipForward } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet'
import { selectStageSummaryById } from '@/fork-workstreams/workstream-selectors'
import { selectLatestNonSkippedHandoff, selectStageDecisions } from '@/fork-workstreams/workstreams-slice'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { formatAgentTypeLabel } from '../../../../shared/agent-type-label'
import { effectiveRoundCap } from '../../../../shared/fork-workstreams/pipeline-stage-rules'
import type { Decision } from '../../../../shared/fork-workstreams/workstream-decision-types'
import type {
  MemberGateCheckResult,
  MemberGateCheckStatus,
  StageDecisionKind,
  StageSessionBinding
} from '../../../../shared/fork-workstreams/workstream-pipeline-types'
import {
  DecisionActionError,
  DecisionAnswerControls,
  useWorkstreamMutationAction,
  type DecisionAnswer
} from './WorkstreamDecisionBatchRow'
import { stageGateLabel } from './dashboard/PipelineCard'

const K = 'components.fork-workstreams.pipelines.stageSheet'

const GATE_RESULT_BADGE: Record<
  MemberGateCheckStatus,
  { label: string; variant: 'outline' | 'destructive'; dot?: string }
> = {
  passed: { label: 'passed', variant: 'outline', dot: 'size-1.5 rounded-full bg-status-success' },
  failed: { label: 'failed', variant: 'destructive' },
  'check-error': { label: 'check error', variant: 'destructive' },
  'commit-first': { label: 'commit first', variant: 'outline', dot: 'size-1.5 rounded-full bg-status-warning' },
  'member-busy': { label: 'member busy', variant: 'outline', dot: 'size-1.5 rounded-full bg-status-warning' },
  'not-applicable': { label: "doesn't apply here", variant: 'outline', dot: 'size-1.5 rounded-full bg-status-warning' }
}

const DECISION_KIND_LABEL: Record<StageDecisionKind, string> = {
  'round-cap': 'Round cap',
  'attempts-exhausted': 'Attempts exhausted',
  'check-errors': 'Check errors',
  'relaunches-exhausted': 'Relaunches exhausted',
  'stage-approval': 'Stage approval',
  'handoff-approval': 'Handoff approval',
  'stage-skip': 'Skip request',
  'cast-fallback': 'Cast fallback',
  'missing-skill': 'Missing skill',
  'stuck-hard-limit': 'Stuck session',
  'unanswered-question': 'Unanswered question'
}

function formatBindingHeader(binding: StageSessionBinding): string {
  return [formatAgentTypeLabel(binding.agent), binding.model].filter(Boolean).join(' · ')
}

function CapDecisionSection({
  workstreamId,
  decision,
  onOpenDecision
}: {
  workstreamId: string
  decision: Decision
  onOpenDecision: (decisionId: string) => void
}): React.JSX.Element {
  const { pending, error, run } = useWorkstreamMutationAction(workstreamId)
  const shown = decision.presented ?? { question: decision.question, options: decision.options }
  const kindLabel = decision.stage ? (DECISION_KIND_LABEL[decision.stage.kind] ?? 'Stage decision') : 'Stage decision'

  const answer = (choice: DecisionAnswer): void => {
    void run('decisionAnswer', {
      id: workstreamId,
      decisionId: decision.id,
      ...(choice.optionId !== undefined ? { optionId: choice.optionId } : {}),
      ...(choice.text !== undefined ? { text: choice.text } : {})
    })
  }

  return (
    <div
      data-testid="stage-cap-decision"
      className="space-y-2 rounded-lg border border-status-warning-border bg-status-warning-background/40 p-3 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-status-warning" />
            {kindLabel}
          </Badge>
          <span className="font-medium text-foreground">{shown.question}</span>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => onOpenDecision(decision.id)}
        >
          {translate(`${K}.openDecision`, 'Open decision #{{number}}', {
            number: decision.number
          })}
        </Button>
      </div>
      {decision.state === 'waiting-on-you' ? (
        <div className="space-y-2 pt-1">
          <DecisionAnswerControls
            options={shown.options}
            allowText={shown.options.length === 0}
            disabled={pending}
            onAnswer={answer}
          />
          <DecisionActionError error={error} />
        </div>
      ) : null}
    </div>
  )
}

/** Modal prompt to skip a stage with a reason; shared by DashboardHeader and StageDetailSheet. */
export function SkipStageDialog({
  workstreamId,
  stageId,
  stageName,
  required,
  open,
  onOpenChange
}: {
  workstreamId: string
  stageId: string
  stageName: string
  required: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const [reason, setReason] = useState('')
  const { pending, error, run } = useWorkstreamMutationAction(workstreamId)

  const submit = async (): Promise<void> => {
    const trimmed = reason.trim() || translate(`${K}.skipDefaultReason`, 'Skipped by user')
    const ok = await run('stageSkipRequest', { id: workstreamId, stageId, reason: trimmed })
    if (ok) {
      setReason('')
      onOpenChange(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{translate(`${K}.skipConfirm`, 'Skip stage')}: {stageName}</DialogTitle>
          <DialogDescription>
            {required
              ? translate(`${K}.skipRequiredNote`, 'This stage is marked required, so only you can skip it.')
              : translate(`${K}.skipReasonLabel`, 'Reason for skipping')}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Input
            value={reason}
            disabled={pending}
            onChange={(event) => setReason(event.target.value)}
            placeholder={translate(`${K}.skipReasonPlaceholder`, 'Why is this stage being skipped?')}
            aria-label={translate(`${K}.skipReasonLabel`, 'Reason for skipping')}
          />
          <DecisionActionError error={error} />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {translate(`${K}.skipCancel`, 'Cancel')}
          </Button>
          <Button type="button" disabled={pending} onClick={() => void submit()}>
            {translate(`${K}.skipConfirm`, 'Skip stage')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Full view of one pipeline stage in a right-hand Sheet: gate results per repo, rounds with
 * resolved agents and verdicts, cast and why, handoff note, cap decision, and skip action.
 */
export function StageDetailSheet({
  workstreamId,
  stageId,
  onClose
}: {
  workstreamId: string
  stageId: string
  onClose: () => void
}): React.JSX.Element {
  const workstream = useAppStore((s) => s.workstreamsById[workstreamId])
  const openDecisionDetail = useAppStore((s) => s.openDecisionDetail)
  const summary = workstream ? selectStageSummaryById(workstream, stageId) : null
  const [skipOpen, setSkipOpen] = useState(false)
  const [skipReason, setSkipReason] = useState('')
  const { pending: skipPending, error: skipError, run: runSkip } = useWorkstreamMutationAction(
    workstreamId
  )

  const stageDecisions = workstream ? selectStageDecisions(workstream, stageId) : []
  const openDecisions = stageDecisions.filter((decision) => decision.state !== 'settled')
  const cap = summary?.stage.rounds ? effectiveRoundCap(summary.stage, summary.state) : null
  const isCapped = Boolean(
    summary &&
      cap !== null &&
      summary.state.round >= cap &&
      summary.state.status !== 'passed' &&
      summary.state.status !== 'skipped'
  )
  const previousHandoff = summary
    ? selectLatestNonSkippedHandoff(summary.run, summary.stage.id)
    : null

  const submitSkip = async (): Promise<void> => {
    if (!summary) {
      return
    }
    const trimmed = skipReason.trim() || translate(`${K}.skipDefaultReason`, 'Skipped by user')
    const ok = await runSkip('stageSkipRequest', {
      id: workstreamId,
      stageId: summary.stage.id,
      reason: trimmed
    })
    if (ok) {
      setSkipOpen(false)
      setSkipReason('')
    }
  }

  const metaParts: string[] = []
  if (summary?.stage.skill) {
    metaParts.push(translate(`${K}.skillMeta`, 'Skill: {{skill}}', { skill: summary.stage.skill }))
  }
  if (summary && cap !== null) {
    metaParts.push(translate(`${K}.roundsMeta`, 'up to {{count}} rounds', { count: cap }))
  }
  if (summary?.stage.interactive) {
    metaParts.push(translate(`${K}.interactiveMeta`, 'interactive'))
  }
  if (summary?.stage.required) {
    metaParts.push(translate(`${K}.requiredMeta`, 'required'))
  }

  const canSkip = Boolean(
    summary &&
      summary.run.status === 'running' &&
      summary.state.status !== 'passed' &&
      summary.state.status !== 'skipped'
  )

  return (
    <Sheet open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <SheetContent side="right" data-testid="stage-detail-sheet">
        <SheetHeader>
          <SheetTitle>
            {summary
              ? translate(`${K}.title`, '{{name}} · stage {{index}} of {{total}}', {
                  name: summary.stage.name,
                  index: summary.index + 1,
                  total: summary.total
                })
              : stageId}
          </SheetTitle>
          <SheetDescription>
            {summary
              ? metaParts.join(' · ') || stageGateLabel(summary.stage)
              : translate(`${K}.notFound`, 'This stage is no longer in the pipeline.')}
          </SheetDescription>
        </SheetHeader>

        {workstream && summary ? (
          <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-4 pb-4">
            {isCapped && cap !== null ? (
              <div
                role="status"
                className="rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-xs text-status-warning-foreground"
              >
                {translate(
                  `${K}.capReachedBanner`,
                  "Round cap reached ({{round}} of {{max}}) and the gate hasn't passed.",
                  { round: summary.state.round, max: cap }
                )}
              </div>
            ) : null}

            {openDecisions.map((decision) => (
              <CapDecisionSection
                key={decision.id}
                workstreamId={workstream.id}
                decision={decision}
                onOpenDecision={(decisionId) => openDecisionDetail(workstream.id, decisionId)}
              />
            ))}

            <Card data-testid="stage-gate-results">
              <CardHeader>
                <CardTitle>
                  {translate(`${K}.gateResultsTitle`, 'Gate · {{gate}}', { gate: stageGateLabel(summary.stage) })}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-2 text-xs">
                  {summary.state.gateResults.length > 0 ? (
                    <div className="divide-y divide-border">
                      {summary.state.gateResults.map((result: MemberGateCheckResult) => {
                        const badge = GATE_RESULT_BADGE[result.status]
                        return (
                          <div key={`${result.hostId}:${result.memberKey}`} className="space-y-1 py-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono font-medium text-foreground">{result.memberKey}</span>
                              <Badge variant={badge.variant}>
                                {badge.dot ? <span aria-hidden="true" className={badge.dot} /> : null}
                                {badge.label}
                              </Badge>
                            </div>
                            <p className="text-muted-foreground">{result.summary}</p>
                            {result.outputTail ? (
                              <pre className="scrollbar-sleek max-h-24 overflow-auto rounded border border-border bg-code-background p-2 font-mono text-2xs text-foreground">
                                {result.outputTail}
                              </pre>
                            ) : null}
                          </div>
                        )
                      })}
                    </div>
                  ) : null}
                  {summary.state.verdicts.length > 0 ? (
                    <div className="divide-y divide-border">
                      {summary.state.verdicts.map((verdict, index) => {
                        const session = summary.state.sessions.find((c) => c.sessionId === verdict.bySessionId)
                        return (
                          <div key={`${verdict.bySessionId}:${verdict.memberKey}:${verdict.round}:${index}`} className="space-y-1 py-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-mono font-medium text-foreground">{verdict.memberKey}</span>
                              <div className="flex items-center gap-1.5">
                                <Badge variant="outline">
                                  <span
                                    aria-hidden="true"
                                    className={
                                      verdict.status === 'pass'
                                        ? 'size-1.5 rounded-full bg-status-success'
                                        : 'size-1.5 rounded-full bg-status-warning'
                                    }
                                  />
                                  {verdict.status === 'pass' ? 'PASS' : 'NEEDS_FIXES'}
                                </Badge>
                                <span className="text-muted-foreground">round {verdict.round}</span>
                              </div>
                            </div>
                            <div className="text-muted-foreground">
                              {session ? formatBindingHeader(session) : verdict.bySessionId}
                              {verdict.relayedBy ? ' (relayed)' : ''} · {verdict.summary}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  ) : null}
                  {summary.state.gateResults.length === 0 && summary.state.verdicts.length === 0 ? (
                    <p className="text-muted-foreground">{translate(`${K}.gateResultsEmpty`, 'No gate checks run yet.')}</p>
                  ) : null}
                  {summary.state.reproTestModifiedByFix ? (
                    <p className="text-status-warning-foreground">
                      {translate(`${K}.reproModifiedNote`, 'The locked reproduction test file was modified by Fix; the locked test still ran.')}
                    </p>
                  ) : null}
                </div>
              </CardContent>
            </Card>

            {summary.stage.rounds || summary.state.rounds.length > 0 ? (
              <Card data-testid="stage-rounds">
                <CardHeader>
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle>{translate(`${K}.roundsTitle`, 'Rounds')}</CardTitle>
                    {summary.stage.rounds ? (
                      <span className="text-xs text-muted-foreground">
                        {summary.stage.rounds.mode === 'check-then-fix'
                          ? translate(`${K}.roundCheckFix`, 'check → fix')
                          : translate(`${K}.roundSingleAgent`, 'single agent')}
                      </span>
                    ) : null}
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="space-y-2.5 text-xs">
                    {summary.state.rounds.map((roundRecord) => {
                      const roundSessions = summary.state.sessions.filter(
                        (s) => s.round === roundRecord.round || roundRecord.sessionIds.includes(s.sessionId)
                      )
                      const roundVerdicts = summary.state.verdicts.filter((v) => v.round === roundRecord.round)
                      const inProgress =
                        summary.state.round === roundRecord.round &&
                        (summary.state.status === 'in-round' || summary.state.status === 'open' || summary.state.status === 'checking-gate')
                      return (
                        <div key={roundRecord.round} className="space-y-1 border-b border-border pb-2 last:border-b-0 last:pb-0">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-foreground">
                              {translate(`${K}.roundHeading`, 'Round {{round}}', { round: roundRecord.round })}
                            </span>
                            {inProgress ? (
                              <Badge variant="outline">
                                <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />
                                {translate(`${K}.roundInProgress`, 'in progress')}
                              </Badge>
                            ) : null}
                          </div>
                          {roundSessions.map((session) => (
                            <div key={session.sessionId} className="text-muted-foreground">
                              <span className="font-medium capitalize text-foreground">{session.role}:</span> {formatBindingHeader(session)}
                            </div>
                          ))}
                          {roundVerdicts.map((verdict, index) => (
                            <div key={`${verdict.bySessionId}:${verdict.memberKey}:${index}`} className="text-muted-foreground">
                              {verdict.status === 'pass' ? 'PASS' : 'NEEDS_FIXES'}
                              {verdict.findingKeys.length > 0 ? ` · ${translate(`${K}.roundFindings`, '{{count}} findings', { count: verdict.findingKeys.length })}` : ''} — {verdict.summary}
                            </div>
                          ))}
                        </div>
                      )
                    })}
                  </div>
                </CardContent>
              </Card>
            ) : null}

            <Card data-testid="stage-cast-detail">
              <CardHeader><CardTitle>{translate(`${K}.castTitle`, 'Who and why')}</CardTitle></CardHeader>
              <CardContent>
                <div className="space-y-1.5 text-xs">
                  {summary.state.sessions.length > 0 ? (
                    summary.state.sessions.map((session) => (
                      <div key={session.sessionId} className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium capitalize text-foreground">{session.role}:</span>
                          <span>{formatBindingHeader(session)}</span>
                          <Badge variant="outline">{session.surface}</Badge>
                          {session.taintedAsAuthor ? (
                            <Badge variant="destructive">{translate(`${K}.castTainted`, 'modified files (cannot review)')}</Badge>
                          ) : null}
                        </div>
                        {session.castReason ? <div className="text-muted-foreground">{session.castReason}</div> : null}
                      </div>
                    ))
                  ) : (
                    <p className="text-muted-foreground">{translate(`${K}.castNone`, 'No sessions launched for this stage yet.')}</p>
                  )}
                </div>
              </CardContent>
            </Card>

            <Card data-testid="stage-handoff-note">
              <CardHeader><CardTitle>{translate(`${K}.handoffTitle`, 'Handoff note')}</CardTitle></CardHeader>
              <CardContent>
                <div className="space-y-2 text-xs">
                  {summary.state.handoffNote ? (
                    <p className="whitespace-pre-wrap text-foreground">{summary.state.handoffNote}</p>
                  ) : (
                    <p className="text-muted-foreground">{translate(`${K}.handoffEmpty`, 'Written when the stage ends.')}</p>
                  )}
                  {previousHandoff ? (
                    <div className="space-y-1 border-t border-border pt-2">
                      <div className="font-medium text-muted-foreground">
                        {translate(`${K}.handoffPreviousTitle`, 'Handoff from previous stage')} ({previousHandoff.stage.name})
                      </div>
                      <p className="whitespace-pre-wrap text-foreground">{previousHandoff.note}</p>
                    </div>
                  ) : null}
                  {Object.keys(summary.state.outputs).length > 0 ? (
                    <div className="space-y-1 border-t border-border pt-2">
                      <div className="font-medium text-muted-foreground">{translate(`${K}.outputsTitle`, 'Declared outputs')}</div>
                      {Object.entries(summary.state.outputs).map(([key, path]) => (
                        <div key={key} className="font-mono text-2xs text-foreground">{key}: {path}</div>
                      ))}
                    </div>
                  ) : null}
                </div>
              </CardContent>
            </Card>

            {canSkip ? (
              <div className="space-y-2 pt-1">
                {!skipOpen ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="stage-skip-btn"
                    onClick={() => setSkipOpen(true)}
                  >
                    <SkipForward aria-hidden="true" />
                    {translate(`${K}.skipBtn`, 'Skip this stage…')}
                  </Button>
                ) : (
                  <div className="space-y-2 rounded-lg border border-border bg-card p-3">
                    {summary.stage.required ? (
                      <p className="text-xs text-status-warning-foreground">
                        {translate(`${K}.skipRequiredNote`, 'This stage is marked required, so only you can skip it.')}
                      </p>
                    ) : null}
                    <Input
                      value={skipReason}
                      disabled={skipPending}
                      onChange={(event) => setSkipReason(event.target.value)}
                      placeholder={translate(`${K}.skipReasonPlaceholder`, 'Why is this stage being skipped?')}
                      aria-label={translate(`${K}.skipReasonLabel`, 'Reason for skipping')}
                    />
                    <DecisionActionError error={skipError} />
                    <div className="flex items-center gap-2">
                      <Button type="button" size="sm" disabled={skipPending} data-testid="stage-skip-confirm-btn" onClick={() => void submitSkip()}>
                        {translate(`${K}.skipConfirm`, 'Skip stage')}
                      </Button>
                      <Button type="button" variant="ghost" size="sm" disabled={skipPending} onClick={() => { setSkipOpen(false); setSkipReason('') }}>
                        {translate(`${K}.skipCancel`, 'Cancel')}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
