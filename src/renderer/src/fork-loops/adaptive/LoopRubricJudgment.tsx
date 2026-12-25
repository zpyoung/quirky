import { Check, CircleHelp, X, type LucideIcon } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { LoopRubricJudgmentView } from '../../../../shared/fork-loops/loop-rubric-judgment'
import type { CriterionStatus } from '../../../../shared/fork-loops/rubric-assessment'
import { SECTION_HEADING } from '../loop-rail-parts'

const GLYPH: Record<CriterionStatus, { icon: LucideIcon; tone: string }> = {
  pass: { icon: Check, tone: 'text-status-success' },
  fail: { icon: X, tone: 'text-destructive' },
  unknown: { icon: CircleHelp, tone: 'text-status-warning-foreground' }
}

function statusLabel(status: CriterionStatus): string {
  switch (status) {
    case 'pass':
      return translate('fork.loops.adaptive.judgment.pass', 'Pass')
    case 'fail':
      return translate('fork.loops.adaptive.judgment.fail', 'Fail')
    case 'unknown':
      return translate('fork.loops.adaptive.judgment.unknown', 'Could not judge')
  }
}

function callsText({ count, costUsd, unmeasured }: LoopRubricJudgmentView['calls']): string {
  const calls =
    count === 1
      ? translate('fork.loops.adaptive.judgment.calls_one', '1 model call')
      : translate('fork.loops.adaptive.judgment.calls_other', '{{count}} model calls', { count })
  const amount = costUsd === null ? null : `$${costUsd.toFixed(2)}`
  const cost =
    amount === null
      ? translate('fork.loops.adaptive.judgment.costUnknown', 'cost not measured')
      : unmeasured > 0
        ? translate('fork.loops.adaptive.judgment.costAtLeast', 'at least {{amount}}', { amount })
        : amount
  return `${calls} · ${cost}`
}

function Criterion({
  criterion
}: {
  criterion: LoopRubricJudgmentView['criteria'][number]
}): React.JSX.Element {
  const { name, status, role, rationale, disagreement, missingEvidence } = criterion
  const { icon: Glyph, tone } = GLYPH[status]
  return (
    <li className="space-y-0.5 text-xs">
      <div className="flex items-start gap-2">
        <Glyph aria-hidden className={cn('mt-0.5 size-3 shrink-0', tone)} />
        <span className="min-w-0 flex-1 break-words">
          {name}
          {role === 'preference' ? (
            <span className="text-muted-foreground">
              {' · '}
              {translate('fork.loops.adaptive.judgment.preference', 'preference')}
            </span>
          ) : null}
        </span>
        <span className="shrink-0 text-muted-foreground">{statusLabel(status)}</span>
      </div>
      {rationale ? <p className="pl-5 break-words text-muted-foreground">{rationale}</p> : null}
      {disagreement ? (
        <p className="pl-5 text-status-warning-foreground">
          {translate('fork.loops.adaptive.judgment.disagreement', 'Repeated calls disagreed.')}
        </p>
      ) : null}
      {missingEvidence.length > 0 ? (
        <p className="pl-5 text-status-warning-foreground">
          {translate(
            'fork.loops.adaptive.judgment.missingEvidence',
            'Some of the evidence it needs was not available.'
          )}
        </p>
      ) : null}
    </li>
  )
}

/** A model's judgment, shown as one: who judged, by which criteria, and what it could not see. */
export function LoopRubricJudgment({
  judgment
}: {
  judgment: LoopRubricJudgmentView
}): React.JSX.Element {
  const { outcome, criteria, assessor, calls, rubricRevision } = judgment
  const title = translate('fork.loops.adaptive.judgment.title', 'Rubric judgment')
  return (
    <section aria-label={title} className="mt-3 space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <h4 className={SECTION_HEADING}>{title}</h4>
        <span className="text-xs">{statusLabel(outcome)}</span>
      </div>
      <ul className="space-y-1.5">
        {criteria.map((criterion) => (
          <Criterion key={criterion.id} criterion={criterion} />
        ))}
      </ul>
      <p className="text-xs break-words text-muted-foreground">
        {translate(
          'fork.loops.adaptive.judgment.by',
          'Judged by {{assessor}}, rubric version {{revision}}',
          { assessor: assessor.model ?? assessor.binary, revision: rubricRevision }
        )}
        {` · ${callsText(calls)}`}
      </p>
    </section>
  )
}
