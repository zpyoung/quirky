import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { translate } from '@/i18n/i18n'
import type { LoopAcceptUnmeasuredParams } from '../../../../shared/fork-loops/adaptive-loop-api'
import type {
  LoopBudgetAmount,
  LoopBudgetEventView,
  LoopBudgetReport,
  LoopBudgetSummary,
  LoopNestedReport
} from '../../../../shared/fork-loops/loop-budget-report'
import { formatMicros } from '../../../../shared/fork-loops/loop-dollars'
import type { LoopCaps, LoopState } from '../../../../shared/fork-loops/loop-types'
import { refusedWorkText, type RefusedWork } from '../../../../shared/fork-loops/refused-work'
import type { LoopHost } from '../loop-host'
import { formatLoopDuration } from '../loop-duration-text'
import { SECTION_HEADING } from '../loop-rail-parts'
import { loopReasonLabel } from './loop-reason-label'
import { operationCostText } from './loop-money-text'
import { raceRefusalMessage } from './race-refusal-text'
import { LoopBudgetScope, nestedAgentText } from './LoopNestedWork'
import { LoopReadSection } from './LoopReadSection'
import { useLoopHostRead } from './use-loop-host-read'

const WORKING_POLL_MS = 20_000

type Enforcement = LoopBudgetSummary['enforcement'][number]
type LoopUnmeasuredOperation = LoopBudgetSummary['unmeasured'][number]

function limitLabel(limit: Enforcement['limit']): string {
  switch (limit) {
    case 'iterations':
      return translate('fork.loops.adaptive.budget.limit.iterations', 'Iterations')
    case 'time':
      return translate('fork.loops.adaptive.budget.limit.time', 'Time')
    case 'cost':
      return translate('fork.loops.adaptive.budget.limit.cost', 'Cost')
    case 'resets':
      return translate('fork.loops.adaptive.budget.limit.resets', 'Fresh starts')
    case 'concurrency':
      return translate('fork.loops.adaptive.budget.limit.concurrency', 'Work at once')
  }
}

function whenLabel(when: Enforcement['when']): string {
  switch (when) {
    case 'before-dispatch':
      return translate('fork.loops.adaptive.budget.when.before', 'checked before each start')
    case 'between-turns':
      return translate(
        'fork.loops.adaptive.budget.when.between',
        'checked between iterations, so one iteration can go over'
      )
    case 'in-flight':
      return translate('fork.loops.adaptive.budget.when.during', 'stops work that is running')
  }
}

function kindLabel(kind: string): string {
  switch (kind) {
    case 'worker':
      return translate('fork.loops.adaptive.budget.kind.worker', 'Agent work')
    case 'evaluator':
    case 'reviewer':
    case 'referee':
      return translate('fork.loops.adaptive.budget.kind.judge', 'Judging the result')
    case 'check':
      return translate('fork.loops.adaptive.budget.kind.check', 'Running a check')
    case 'retry':
    case 'correction':
      return translate('fork.loops.adaptive.budget.kind.retry', 'Retry')
    case 'reset':
      return translate('fork.loops.adaptive.budget.kind.reset', 'Fresh start')
    case 'nested-run':
      return translate('fork.loops.adaptive.budget.kind.nested', 'Work in another agent')
    default:
      return translate('fork.loops.adaptive.budget.kind.other', 'Other work')
  }
}

function refusedWorkLabel(work: RefusedWork): string {
  switch (work.kind) {
    case 'next-attempt':
      return translate('fork.loops.adaptive.budget.refusedWork.nextAttempt', 'The next attempt')
    case 'race':
      return translate(
        'fork.loops.adaptive.budget.refusedWork.race',
        'A race of {{workers}} workers',
        { workers: work.workers }
      )
    case 'another-agent':
      return kindLabel('nested-run')
    case 'call':
      return kindLabel(work.call)
  }
}

function operationLabel({ kind, n }: Pick<LoopUnmeasuredOperation, 'kind' | 'n'>): string {
  return n === null
    ? kindLabel(kind)
    : translate('fork.loops.adaptive.budget.operation', '{{kind}}, iteration {{n}}', {
        kind: kindLabel(kind),
        n
      })
}

function AmountRow({
  label,
  amount,
  format
}: {
  label: string
  amount: LoopBudgetAmount
  format: (value: number) => string
}): React.JSX.Element | null {
  const { held, remaining, remainingIsUpperBound, limit } = amount
  if (limit === null && !held) {
    return null
  }
  const left =
    limit === null
      ? null
      : remaining === null
        ? translate('fork.loops.adaptive.budget.leftUnknown', 'unknown amount left')
        : remainingIsUpperBound
          ? translate('fork.loops.adaptive.budget.leftAtMost', 'at most {{amount}} left', {
              amount: format(Math.max(0, remaining))
            })
          : translate('fork.loops.adaptive.budget.left', '{{amount}} left', {
              amount: format(Math.max(0, remaining))
            })
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right">
        {[
          ...(left === null ? [] : [left]),
          ...(held
            ? [
                translate('fork.loops.adaptive.budget.held', '{{amount}} held for work', {
                  amount: format(held)
                })
              ]
            : [])
        ].join(' · ')}
      </dd>
    </div>
  )
}

function amountOf(text: string): number | null {
  const value = Number(text)
  return text.trim() !== '' && Number.isFinite(value) && value >= 0 ? value : null
}

/** The person says what unmeasured work cost; Quirky never fills in a zero. */
function UnmeasuredOperation({
  operation,
  startedAgent,
  needsCost,
  needsTime,
  disabled,
  onAccept
}: {
  operation: LoopUnmeasuredOperation
  startedAgent: LoopNestedReport['agents'][string] | undefined
  needsCost: boolean
  needsTime: boolean
  disabled: boolean
  onAccept: (amounts: Omit<LoopAcceptUnmeasuredParams, 'loopId' | 'operationId'>) => void
}): React.JSX.Element {
  const [cost, setCost] = useState('')
  const [minutes, setMinutes] = useState('')
  const costUsd = amountOf(cost)
  const activeMinutes = amountOf(minutes)
  const label = [
    operationLabel(operation),
    ...(startedAgent ? [nestedAgentText(startedAgent)] : [])
  ].join(' · ')
  const invalid =
    (cost.trim() === '' ? needsCost : costUsd === null) ||
    (minutes.trim() === '' ? needsTime : activeMinutes === null)
  return (
    <li>
      <form
        aria-label={label}
        className="space-y-1"
        onSubmit={(event) => {
          event.preventDefault()
          if (!invalid) {
            onAccept({
              ...(costUsd === null ? {} : { assumedCostUsd: costUsd }),
              ...(activeMinutes === null ? {} : { assumedActiveMinutes: activeMinutes })
            })
          }
        }}
      >
        <p className="text-xs">{label}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="w-24"
            inputMode="decimal"
            aria-label={translate('fork.loops.adaptive.budget.assumedCost', 'Cost to count (USD)')}
            placeholder={translate('fork.loops.adaptive.budget.costPlaceholder', 'USD')}
            value={cost}
            onChange={(event) => setCost(event.target.value)}
          />
          <Input
            className="w-24"
            inputMode="decimal"
            aria-label={translate('fork.loops.adaptive.budget.assumedMinutes', 'Minutes to count')}
            placeholder={translate('fork.loops.adaptive.budget.minutesPlaceholder', 'minutes')}
            value={minutes}
            onChange={(event) => setMinutes(event.target.value)}
          />
          <Button type="submit" variant="outline" size="sm" disabled={disabled || invalid}>
            {translate('fork.loops.adaptive.budget.accept', 'Count it')}
          </Button>
        </div>
      </form>
    </li>
  )
}

function callerLabel(by: LoopBudgetEventView['by']): string {
  switch (by) {
    case 'local-cli':
      return translate('fork.loops.adaptive.budget.by.cli', 'command line')
    case 'desktop':
      return translate('fork.loops.adaptive.budget.by.desktop', 'this app')
    case 'paired-device':
      return translate('fork.loops.adaptive.budget.by.paired', 'paired device')
    case 'avatar':
      return translate('fork.loops.adaptive.budget.by.avatar', 'Avatar')
    case 'host':
      return translate('fork.loops.adaptive.budget.by.host', 'the host')
    case 'unknown':
      return translate('fork.loops.adaptive.budget.by.unknown', 'unknown')
  }
}

function BudgetHistory({ report }: { report: LoopBudgetReport }): React.JSX.Element {
  const { operations, omittedOperations, events, nestedWork } = report
  return (
    <div className="space-y-2 text-xs">
      {operations.length === 0 ? (
        <p className="text-muted-foreground">
          {translate('fork.loops.adaptive.budget.noOperations', 'Nothing has been spent yet.')}
        </p>
      ) : (
        <ul className="space-y-1">
          {operations.map((operation) => {
            const startedAgent = nestedWork?.agents[operation.operationId]
            return (
              <li key={operation.operationId}>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0 truncate">{operationLabel(operation)}</span>
                  <span className="shrink-0 tabular-nums">{operationCostText(operation)}</span>
                </div>
                {startedAgent ? (
                  <p className="break-words text-muted-foreground">
                    {nestedAgentText(startedAgent)}
                  </p>
                ) : null}
                {operation.explanation ? (
                  <p className="break-words text-muted-foreground">{operation.explanation}</p>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
      {omittedOperations > 0 ? (
        <p className="text-muted-foreground">
          {omittedOperations === 1
            ? translate('fork.loops.adaptive.budget.omitted_one', '1 older entry not shown')
            : translate(
                'fork.loops.adaptive.budget.omitted_other',
                '{{count}} older entries not shown',
                { count: omittedOperations }
              )}
        </p>
      ) : null}
      {events.length > 0 ? (
        <ul
          aria-label={translate('fork.loops.adaptive.budget.changes', 'Limit changes')}
          className="space-y-1"
        >
          {events.map(({ at, kind, detail, by }) => (
            <li key={`${at}:${detail}`} className="break-words">
              {kind === 'refused'
                ? translate('fork.loops.adaptive.budget.refused', 'Refused: {{detail}} ({{by}})', {
                    detail: refusedWorkText(detail, {
                      workOf: refusedWorkLabel,
                      raceOf: raceRefusalMessage,
                      reasonOf: loopReasonLabel
                    }),
                    by: callerLabel(by)
                  })
                : translate('fork.loops.adaptive.budget.granted', '{{detail}} ({{by}})', {
                    detail,
                    by: callerLabel(by)
                  })}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

/** What is left, what is held, and work whose cost nobody measured. Unknown is never a zero. */
export function LoopBudgetPanel({
  loopId,
  loopState,
  budget,
  caps,
  host,
  busy,
  onAccept,
  saysUnverifiedAgents
}: {
  loopId: string
  loopState: LoopState
  budget: LoopBudgetSummary
  caps: LoopCaps
  host: LoopHost
  busy: boolean
  onAccept: (params: LoopAcceptUnmeasuredParams) => void
  /** False when the card above says it. */
  saysUnverifiedAgents?: boolean
}): React.JSX.Element {
  const { counts, costMicros, activeMs, externalWaitMs, assumedMicros, resets } = budget
  const title = translate('fork.loops.adaptive.budget.title', 'Allowance')
  const [round, setRound] = useState(0)
  const version = [
    round,
    loopId,
    loopState,
    costMicros.spent,
    ...Object.values(counts),
    budget.unmeasured.length
  ].join(':')
  const { status, data } = useLoopHostRead(host, version, (api) => api.budget(loopId))
  const isWorking = (data?.nestedWork?.working ?? 0) > 0
  useEffect(() => {
    if (!isWorking) {
      return
    }
    // an agent can end without changing the cost, which nothing here would show
    const timer = setInterval(() => setRound((last) => last + 1), WORKING_POLL_MS)
    return () => clearInterval(timer)
  }, [isWorking])
  return (
    <section aria-label={title} className="space-y-2">
      <h3 className={SECTION_HEADING}>{title}</h3>
      <dl className="space-y-1 text-xs">
        <AmountRow label={limitLabel('cost')} amount={costMicros} format={formatMicros} />
        <AmountRow label={limitLabel('time')} amount={activeMs} format={formatLoopDuration} />
        {resets.limit === null ? null : (
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-muted-foreground">{limitLabel('resets')}</dt>
            <dd>
              {translate('fork.loops.rail.meter.ofCap', '{{spent}} of {{cap}}', {
                spent: resets.used,
                cap: resets.limit
              })}
            </dd>
          </div>
        )}
        {externalWaitMs > 0 ? (
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-muted-foreground">
              {translate('fork.loops.adaptive.budget.waiting', 'Waiting, not counted')}
            </dt>
            <dd>{formatLoopDuration(externalWaitMs)}</dd>
          </div>
        ) : null}
        {assumedMicros > 0 ? (
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-muted-foreground">
              {translate('fork.loops.adaptive.budget.assumed', 'Entered by you, not measured')}
            </dt>
            <dd>{formatMicros(assumedMicros)}</dd>
          </div>
        ) : null}
      </dl>
      {data === null && status !== 'failed' ? null : (
        <LoopBudgetScope nestedWork={data?.nestedWork} saysUnverified={saysUnverifiedAgents} />
      )}
      {activeMs.remainingIsUpperBound ? (
        <p className="text-xs text-status-warning-foreground">
          {translate(
            'fork.loops.adaptive.budget.partialTime',
            "Some running time wasn't measured."
          )}
        </p>
      ) : null}
      {budget.unmeasured.length > 0 ? (
        <div className="space-y-2 rounded-md border border-status-warning-border bg-status-warning-background p-2 text-status-warning-foreground">
          <p className="text-xs">
            {translate(
              'fork.loops.adaptive.budget.unmeasured',
              "Quirky couldn't measure this work. A loop with a limit waits until you say what to count."
            )}
          </p>
          <ul className="space-y-2">
            {budget.unmeasured.map((operation) => (
              <UnmeasuredOperation
                key={operation.operationId}
                operation={operation}
                startedAgent={data?.nestedWork?.agents[operation.operationId]}
                // nobody is asked to guess an amount that the host measured for all work
                needsCost={caps.maxCostUsd !== undefined && costMicros.remainingIsUpperBound}
                needsTime={caps.maxActiveMinutes !== undefined && activeMs.remainingIsUpperBound}
                disabled={busy}
                onAccept={(amounts) =>
                  onAccept({ loopId, operationId: operation.operationId, ...amounts })
                }
              />
            ))}
          </ul>
        </div>
      ) : null}
      {budget.enforcement.length > 0 ? (
        <ul className="space-y-0.5 text-xs text-muted-foreground">
          {budget.enforcement.map(({ limit, when }) => (
            <li key={limit}>{`${limitLabel(limit)}: ${whenLabel(when)}`}</li>
          ))}
        </ul>
      ) : null}
      <LoopReadSection
        title={translate('fork.loops.adaptive.budget.history', 'Spending history')}
        host={host}
        version={version}
        read={(api) => api.budget(loopId)}
      >
        {(report) => <BudgetHistory report={report} />}
      </LoopReadSection>
    </section>
  )
}
