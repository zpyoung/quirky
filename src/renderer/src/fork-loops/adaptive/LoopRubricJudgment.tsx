import { Check, CircleHelp, X, type LucideIcon } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { AdaptiveLoopConfig } from '../../../../shared/fork-loops/adaptive-objective'
import { formatDollars } from '../../../../shared/fork-loops/loop-dollars'
import {
  missingArtifacts,
  rubricReason,
  type LoopRubricArtifactView,
  type LoopRubricJudgmentView
} from '../../../../shared/fork-loops/loop-rubric-judgment'
import type { CriterionStatus } from '../../../../shared/fork-loops/rubric-assessment'
import { SECTION_HEADING } from '../loop-rail-parts'
import { LoopVersionComparison } from './LoopVersionComparison'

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

function assessorText({
  assessor,
  rubricRevision: revision,
  promptVersion: prompt
}: LoopRubricJudgmentView): string {
  const name = assessor.model ?? assessor.binary
  return prompt === undefined
    ? translate(
        'fork.loops.adaptive.judgment.by',
        'Judged by {{assessor}}, rubric version {{revision}}',
        { assessor: name, revision }
      )
    : translate(
        'fork.loops.adaptive.judgment.byPrompt',
        'Judged by {{assessor}}, rubric version {{revision}}, judge prompt version {{prompt}}',
        { assessor: name, revision, prompt }
      )
}

function callsText({ count, costUsd, unmeasured }: LoopRubricJudgmentView['calls']): string {
  const calls =
    count === 1
      ? translate('fork.loops.adaptive.judgment.calls_one', '1 model call')
      : translate('fork.loops.adaptive.judgment.calls_other', '{{count}} model calls', { count })
  const amount = costUsd === null ? null : formatDollars(costUsd)
  const cost =
    amount === null
      ? translate('fork.loops.adaptive.judgment.costUnknown', 'cost not measured')
      : unmeasured > 0
        ? translate('fork.loops.adaptive.judgment.costAtLeast', 'at least {{amount}}', { amount })
        : amount
  return `${calls} · ${cost}`
}

function reasonText(
  reason: string,
  judgment: LoopRubricJudgmentView,
  adaptive: AdaptiveLoopConfig
): string {
  const { code, name } = rubricReason(reason, judgment, adaptive)
  switch (code) {
    case 'mandatory_failed':
      return translate('fork.loops.adaptive.judgment.reason.mandatoryFailed', '{{name}} failed.', {
        name
      })
    case 'mandatory_unknown':
      return translate(
        'fork.loops.adaptive.judgment.reason.mandatoryUnknown',
        "{{name}} couldn't be judged.",
        { name }
      )
    case 'constraint_failed':
      return translate(
        'fork.loops.adaptive.judgment.reason.constraintFailed',
        'The constraint {{name}} failed.',
        { name }
      )
    case 'constraint_unknown':
      return translate(
        'fork.loops.adaptive.judgment.reason.constraintUnknown',
        "The constraint {{name}} wasn't measured.",
        { name }
      )
    case 'scored_below_minimum':
      return translate(
        'fork.loops.adaptive.judgment.reason.scoredBelowMinimum',
        'Too few scored criteria passed.'
      )
    case 'scored_minimum_unknown':
      return translate(
        'fork.loops.adaptive.judgment.reason.scoredMinimumUnknown',
        'Too few scored criteria could be judged.'
      )
    case 'other':
      return translate('fork.loops.adaptive.judgment.reason.other', "The rubric couldn't be used.")
  }
}

function artifactName({ kind, path }: Pick<LoopRubricArtifactView, 'kind' | 'path'>): string {
  if (path !== undefined) {
    return path
  }
  switch (kind) {
    case 'text':
      return translate('fork.loops.adaptive.judgment.artifact.text', 'A file')
    case 'diff':
      return translate('fork.loops.adaptive.judgment.artifact.diff', 'Changed files')
    case 'test-report':
      return translate('fork.loops.adaptive.judgment.artifact.testReport', 'Check output')
    case 'screenshot':
      return translate('fork.loops.adaptive.judgment.artifact.screenshot', 'A screenshot')
  }
}

function unusableText(artifact: ReturnType<typeof missingArtifacts>['unusable'][number]): string {
  const name = artifactName(artifact)
  switch (artifact.reason) {
    case 'not-a-picture':
      return translate(
        'fork.loops.adaptive.judgment.unusable.notPicture',
        '{{name}} (not a PNG, JPEG or WebP picture)',
        { name }
      )
    case 'too-large':
      return translate('fork.loops.adaptive.judgment.unusable.tooLarge', '{{name}} (too large)', {
        name
      })
    case 'unreadable':
      return translate(
        'fork.loops.adaptive.judgment.unusable.unreadable',
        '{{name}} (damaged or unreadable)',
        { name }
      )
    case 'other':
      return name
  }
}

function Criterion({
  criterion,
  artifacts
}: {
  criterion: LoopRubricJudgmentView['criteria'][number]
  artifacts: readonly LoopRubricArtifactView[]
}): React.JSX.Element {
  const { name, status, role, score, rationale, disagreement, evidence } = criterion
  const read = artifacts.filter(({ id }) => evidence.includes(id)).map(artifactName)
  const { absent, unusable } = missingArtifacts(criterion, artifacts)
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
        <span className="shrink-0 text-muted-foreground">
          {role === 'scored' && score !== null
            ? `${statusLabel(status)} · ${translate('fork.loops.adaptive.judgment.score', 'score {{score}}', { score })}`
            : statusLabel(status)}
        </span>
      </div>
      {rationale ? <p className="pl-5 break-words text-muted-foreground">{rationale}</p> : null}
      {disagreement ? (
        <p className="pl-5 text-status-warning-foreground">
          {translate('fork.loops.adaptive.judgment.disagreement', 'Repeated calls disagreed.')}
        </p>
      ) : null}
      {read.length > 0 ? (
        <p className="pl-5 break-words text-muted-foreground">
          {translate('fork.loops.adaptive.judgment.read', 'Based on: {{artifacts}}', {
            artifacts: read.join(', ')
          })}
        </p>
      ) : null}
      {absent.length > 0 ? (
        <p className="pl-5 break-words text-status-warning-foreground">
          {translate('fork.loops.adaptive.judgment.missing', 'Missing: {{artifacts}}', {
            artifacts: absent.map(artifactName).join(', ')
          })}
        </p>
      ) : null}
      {unusable.length > 0 ? (
        <p className="pl-5 break-words text-status-warning-foreground">
          {translate(
            'fork.loops.adaptive.judgment.unusable.list',
            "Couldn't be used: {{artifacts}}",
            { artifacts: unusable.map(unusableText).join(', ') }
          )}
        </p>
      ) : null}
    </li>
  )
}

/** A model's judgment, shown as one: who judged, by which criteria, and what it could not see. */
export function LoopRubricJudgment({
  judgment,
  adaptive
}: {
  judgment: LoopRubricJudgmentView
  adaptive: AdaptiveLoopConfig
}): React.JSX.Element {
  const { outcome, reasons, criteria, artifacts, calls, comparison, missedPictures } = judgment
  const title = translate('fork.loops.adaptive.judgment.title', 'Rubric judgment')
  return (
    <section aria-label={title} className="mt-3 space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <h4 className={SECTION_HEADING}>{title}</h4>
        <span className="text-xs">{statusLabel(outcome)}</span>
      </div>
      {reasons.length > 0 ? (
        <p className="text-xs break-words">
          {reasons.map((reason) => reasonText(reason, judgment, adaptive)).join(' ')}
        </p>
      ) : null}
      {missedPictures ? (
        <p className="text-xs break-words text-status-warning-foreground">
          {translate(
            'fork.loops.adaptive.judgment.missedPictures',
            "An answer was dropped, because the judge didn't get to see every picture."
          )}
        </p>
      ) : null}
      <ul className="space-y-1.5">
        {criteria.map((criterion) => (
          <Criterion key={criterion.id} criterion={criterion} artifacts={artifacts} />
        ))}
      </ul>
      {comparison ? <LoopVersionComparison comparison={comparison} /> : null}
      <p className="text-xs break-words text-muted-foreground">
        {`${assessorText(judgment)} · ${callsText(calls)}`}
      </p>
    </section>
  )
}
