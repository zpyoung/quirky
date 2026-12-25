import { translate } from '@/i18n/i18n'
import type { LoopVersionComparisonView } from '../../../../shared/fork-loops/loop-rubric-judgment'
import type { PairwisePreference } from '../../../../shared/fork-loops/rubric-pairwise'
import { versionComparisonLabel } from './version-comparison-label'

function reasonText(reason: LoopVersionComparisonView['reason']): string | null {
  switch (reason) {
    case 'candidate_failed_requirements':
      return translate(
        'fork.loops.adaptive.comparison.newerFailed',
        'This version failed the rubric.'
      )
    case 'candidate_not_verified':
      return translate(
        'fork.loops.adaptive.comparison.newerUnknown',
        "This version couldn't be judged against the rubric."
      )
    case 'incumbent_failed_requirements':
      return translate(
        'fork.loops.adaptive.comparison.earlierFailed',
        'The earlier version failed the rubric.'
      )
    case 'incumbent_not_verified':
      return translate(
        'fork.loops.adaptive.comparison.earlierUnknown',
        "The earlier version couldn't be judged against the rubric."
      )
    case 'requirements':
    case 'optional_preferences':
      return null
  }
}

function preferenceLabel(preferred: PairwisePreference): string {
  switch (preferred) {
    case 'candidate':
      return translate('fork.loops.adaptive.comparison.prefersNewer', 'This version')
    case 'incumbent':
      return translate('fork.loops.adaptive.comparison.prefersEarlier', 'The earlier version')
    case 'tie':
      return translate('fork.loops.adaptive.comparison.prefersNeither', 'No difference')
    case 'disagreement':
      return translate(
        'fork.loops.adaptive.comparison.orderDecided',
        'The answer changed with the order'
      )
    case 'unknown':
      return translate('fork.loops.adaptive.judgment.unknown', 'Could not judge')
  }
}

/** The reviewer writes "the first" and "the second", so each reason says which one that was. */
function rationaleTexts({
  newerFirst,
  olderFirst
}: LoopVersionComparisonView['criteria'][number]['rationales']): string[] {
  return [
    ...(newerFirst
      ? [
          translate(
            'fork.loops.adaptive.comparison.newerFirst',
            'With this version first: {{reason}}',
            { reason: newerFirst }
          )
        ]
      : []),
    ...(olderFirst
      ? [
          translate(
            'fork.loops.adaptive.comparison.olderFirst',
            'With the earlier version first: {{reason}}',
            { reason: olderFirst }
          )
        ]
      : [])
  ]
}

/** What the reviewer model preferred between this version and the best one before it. */
export function LoopVersionComparison({
  comparison
}: {
  comparison: LoopVersionComparisonView
}): React.JSX.Element {
  const { incumbent, result, reason, criteria } = comparison
  const why = reasonText(reason)
  return (
    <div className="space-y-1 text-xs">
      <div className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 break-words">
          {incumbent
            ? translate('fork.loops.adaptive.comparison.with', 'Compared with iteration {{n}}', {
                n: incumbent.n
              })
            : translate(
                'fork.loops.adaptive.comparison.withStart',
                'Compared with where the loop started'
              )}
        </span>
        <span className="text-right">{versionComparisonLabel(result)}</span>
      </div>
      {why ? <p className="text-muted-foreground">{why}</p> : null}
      {criteria.length > 0 ? (
        <ul className="space-y-1">
          {criteria.map(({ id, name, preferred, rationales }) => (
            <li key={id} className="space-y-0.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 break-words">{name}</span>
                <span className="shrink-0 text-muted-foreground">{preferenceLabel(preferred)}</span>
              </div>
              {rationaleTexts(rationales).map((text) => (
                <p key={text} className="pl-5 break-words text-muted-foreground">
                  {text}
                </p>
              ))}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
