import { Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { SelectField } from '../LoopLabeledFields'
import { withoutLevel, type RubricCriterionDraft } from './rubric-draft'
import { RubricTextField } from './RubricTextField'

function scoreText(score: number): string {
  return translate('fork.loops.adaptive.rubric.score', 'Score {{score}}', { score })
}

function levelLabel(score: number, position: 'best' | 'between' | 'worst', count: number): string {
  if (count === 2) {
    return position === 'best'
      ? translate('fork.loops.adaptive.rubric.passes', 'What a pass looks like')
      : translate('fork.loops.adaptive.rubric.fails', 'What a failure looks like')
  }
  switch (position) {
    case 'best':
      return translate('fork.loops.adaptive.rubric.bestScore', 'Score {{score}}, the best', {
        score
      })
    case 'between':
      return scoreText(score)
    case 'worst':
      return translate('fork.loops.adaptive.rubric.worstScore', 'Score {{score}}, the worst', {
        score
      })
  }
}

/** What each score looks like, best first, and from which one the work passes. */
export function RubricLevelFields({
  criterion,
  idPrefix,
  onChange
}: {
  criterion: RubricCriterionDraft
  idPrefix: string
  onChange: (criterion: RubricCriterionDraft) => void
}): React.JSX.Element {
  const { levels, passesFrom } = criterion
  const last = levels.length - 1
  return (
    <>
      {levels
        .map(({ key, score, text }, index) => (
          <div key={key} className="flex items-end gap-1">
            <div className="min-w-0 flex-1">
              <RubricTextField
                id={`${idPrefix}-level-${key}`}
                label={levelLabel(
                  score,
                  index === last ? 'best' : index === 0 ? 'worst' : 'between',
                  levels.length
                )}
                value={text}
                onChange={(next) =>
                  onChange({
                    ...criterion,
                    levels: levels.map((level) =>
                      level.key === key ? { ...level, text: next } : level
                    )
                  })
                }
              />
            </div>
            {index === 0 || index === last ? null : (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="mb-1.5"
                aria-label={translate(
                  'fork.loops.adaptive.rubric.removeScore',
                  'Remove score {{score}}',
                  { score }
                )}
                onClick={() => onChange(withoutLevel(criterion, key))}
              >
                <Trash2 />
              </Button>
            )}
          </div>
        ))
        .toReversed()}
      {levels.length > 2 ? (
        <SelectField
          label={translate('fork.loops.adaptive.rubric.passesFrom', 'Passes from')}
          value={passesFrom}
          options={levels
            .slice(1)
            .toReversed()
            .map(({ key, score }) => ({ value: key, label: scoreText(score) }))}
          onChange={(value) => onChange({ ...criterion, passesFrom: value })}
        />
      ) : null}
    </>
  )
}
