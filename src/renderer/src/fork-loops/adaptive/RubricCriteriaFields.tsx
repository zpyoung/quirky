import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { CheckboxField, SelectField, TextField } from '../LoopLabeledFields'
import type { AdaptiveFieldError } from './adaptive-draft-state'
import {
  minimumBelowAll,
  newRubricCriterion,
  rubricDraftOfCriteria,
  type CriteriaRubricDraft,
  type RubricDraft
} from './rubric-draft'
import { rubricSourceLabel } from './rubric-evidence-text'
import { RubricCriterionFields } from './RubricCriterionFields'
import { RubricOptionsRow } from './RubricOptionsRow'
import { UnavailableSettingRow } from './UnavailableSettingRow'

function purposeText(comparesVersions: boolean): { title: string; hint: string } {
  return comparesVersions
    ? {
        title: translate('fork.loops.adaptive.rubric.compareTitle', 'Compare versions (optional)'),
        hint: translate(
          'fork.loops.adaptive.rubric.compareHint',
          "When the number doesn't change enough, a separate model compares the result with the best earlier version by these criteria. It isn't told which one is newer."
        )
      }
    : {
        title: translate('fork.loops.adaptive.rubric.title', 'Rubric'),
        hint: translate(
          'fork.loops.adaptive.rubric.hint',
          "A separate model judges the result by these criteria. It doesn't see what the agent said about its own work."
        )
      }
}

function errorText(
  errors: ReadonlySet<AdaptiveFieldError>,
  comparesVersions: boolean
): string | null {
  if (errors.has('rubricTooLarge')) {
    return translate(
      'fork.loops.adaptive.rubric.tooLarge',
      'This rubric is too large. It can hold 20 criteria, 16 pieces of evidence and 32 KB of text, with 200 characters for each name and 1,000 for each score.'
    )
  }
  if (errors.has('rubricPath')) {
    return translate(
      'fork.loops.adaptive.rubric.pathOutside',
      'A file path starts at the workspace folder, for example docs/page.png.'
    )
  }
  if (errors.has('rubric')) {
    return translate(
      'fork.loops.adaptive.rubric.incomplete',
      'Complete every criterion, and make at least one of them count.'
    )
  }
  if (!errors.has('rubricChecks')) {
    return null
  }
  return comparesVersions
    ? translate(
        'fork.loops.adaptive.rubric.needsConstraint',
        'To judge the output of the checks, add a constraint.'
      )
    : translate(
        'fork.loops.adaptive.rubric.needsCheck',
        'To judge the output of the checks, add a required check or a constraint.'
      )
}

const ALL = 'all'

function minimumLabel(count: number): string {
  return count === 0
    ? translate('fork.loops.adaptive.rubric.minimumNone', 'None')
    : translate('fork.loops.adaptive.rubric.minimumSome', 'At least {{n}}', { n: count })
}

/** How many of the scored criteria have to pass; one alone leaves nothing to choose. */
function MinimumField({
  rubric,
  onChange
}: {
  rubric: CriteriaRubricDraft
  onChange: (minimumScored: number | null) => void
}): React.JSX.Element | null {
  const count = rubric.criteria.filter(({ role }) => role === 'scored').length
  const minimum = minimumBelowAll(rubric)
  if (count < 2 && minimum === null) {
    return null
  }
  // a file can ask for none of them; the form doesn't suggest it
  const choices = Array.from({ length: count }, (_, index) => count - 1 - index).filter(
    (choice) => choice > 0 || minimum === 0
  )
  return (
    <SelectField
      label={translate('fork.loops.adaptive.rubric.minimum', 'How many must pass')}
      hint={translate(
        'fork.loops.adaptive.rubric.minimumHint',
        'Of the criteria that count toward the result.'
      )}
      value={minimum === null ? ALL : String(minimum)}
      options={[
        { value: ALL, label: translate('fork.loops.adaptive.rubric.minimumAll', 'All of them') },
        ...choices.map((choice) => ({ value: String(choice), label: minimumLabel(choice) }))
      ]}
      onChange={(value) => onChange(value === ALL ? null : Number(value))}
    />
  )
}

function WholeRubricOptions({
  rubric,
  idPrefix,
  update
}: {
  rubric: CriteriaRubricDraft
  idPrefix: string
  update: (patch: Partial<CriteriaRubricDraft>) => void
}): React.JSX.Element {
  const { requirements, maxSamples, extraEvidence } = rubric
  const extraTitle = translate('fork.loops.adaptive.rubric.extra', 'The judge also reads')
  return (
    <RubricOptionsRow
      title={translate('fork.loops.adaptive.rubric.moreForAll', 'More rubric options')}
      inUse={requirements !== '' || maxSamples > 1 || extraEvidence.length > 0}
    >
      <TextField
        id={`${idPrefix}-rubric-requirements`}
        rows={3}
        label={translate(
          'fork.loops.adaptive.rubric.requirements',
          'What the work must achieve (optional)'
        )}
        hint={translate(
          'fork.loops.adaptive.rubric.requirementsHint',
          "The judge reads this. Empty means the loop's prompt or queue item."
        )}
        value={requirements}
        onChange={(next) => update({ requirements: next })}
      />
      <div className="space-y-1">
        <CheckboxField
          id={`${idPrefix}-rubric-samples`}
          label={translate(
            'fork.loops.adaptive.rubric.samples',
            'Ask up to three times when the answer is unclear'
          )}
          checked={maxSamples > 1}
          onChange={(repeats) => update({ maxSamples: repeats ? 3 : 1 })}
        />
        <p className="text-xs text-muted-foreground">
          {translate(
            'fork.loops.adaptive.rubric.samplesHint',
            'Each time is a model call with its own cost.'
          )}
        </p>
      </div>
      {extraEvidence.length > 0 ? (
        <div className="space-y-1">
          <p className="text-xs font-medium">{extraTitle}</p>
          <ul aria-label={extraTitle} className="space-y-1">
            {extraEvidence.map(({ key, source, path }) => {
              const name = path || rubricSourceLabel(source)
              return (
                <li key={key} className="flex min-h-6 items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 truncate">{name}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={translate(
                      'fork.loops.adaptive.rubric.removeExtra',
                      "Don't show the judge {{name}}",
                      { name }
                    )}
                    onClick={() =>
                      update({ extraEvidence: extraEvidence.filter((entry) => entry.key !== key) })
                    }
                  >
                    <Trash2 />
                  </Button>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
    </RubricOptionsRow>
  )
}

/** The criteria a model judges by, with everything else a rubric can say one step further in. */
export function RubricCriteriaFields({
  rubric,
  comparesVersions,
  hostJudgesRubrics,
  separateJudgeNeeded,
  assessorSupported,
  rubricAssessor,
  onAssessorChange,
  errors,
  problem,
  idPrefix,
  onChange
}: {
  rubric: RubricDraft
  comparesVersions: boolean
  hostJudgesRubrics: boolean
  separateJudgeNeeded: boolean
  assessorSupported: boolean
  rubricAssessor: string
  onAssessorChange: (value: string) => void
  errors: ReadonlySet<AdaptiveFieldError>
  problem: string | null
  idPrefix: string
  onChange: (rubric: RubricDraft) => void
}): React.JSX.Element {
  const { title, hint } = purposeText(comparesVersions)
  if (!hostJudgesRubrics && rubric.kind === 'none') {
    return (
      <UnavailableSettingRow
        label={title}
        reason={translate(
          'fork.loops.adaptive.rubric.hostTooOld',
          "This host's Quirky version can't judge a rubric. Update Quirky on the host."
        )}
      />
    )
  }
  const error = errorText(errors, comparesVersions)
  const shown = rubric.kind === 'criteria' ? rubric : rubricDraftOfCriteria([])
  const { criteria } = shown
  const update = (patch: Partial<CriteriaRubricDraft>): void => {
    const next = { ...shown, ...patch }
    onChange(next.criteria.length === 0 ? { kind: 'none' } : next)
  }
  return (
    <section aria-label={title} className="space-y-3">
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{title}</h4>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      {separateJudgeNeeded && criteria.length > 0 ? (
        assessorSupported ? (
          <SelectField
            label={translate('fork.loops.adaptive.rubric.assessor', 'Separate judge')}
            hint={translate(
              'fork.loops.adaptive.rubric.assessorHint',
              "This loop's agent can't judge without tools, so nothing is sent to another provider until you choose one here."
            )}
            value={rubricAssessor}
            placeholder={translate(
              'fork.loops.adaptive.rubric.assessorPlaceholder',
              'Choose a separate judge'
            )}
            options={[
              {
                value: 'claude',
                label: translate(
                  'fork.loops.adaptive.rubric.assessorClaude',
                  'Claude — runs without tools'
                )
              }
            ]}
            onChange={onAssessorChange}
          />
        ) : (
          <UnavailableSettingRow
            label={translate('fork.loops.adaptive.rubric.assessor', 'Separate judge')}
            reason={translate(
              'fork.loops.adaptive.rubric.assessorHostTooOld',
              "This host's Quirky version can't take a separate judge. Update Quirky on the host."
            )}
          />
        )
      ) : null}
      {criteria.map((criterion, index) => (
        <RubricCriterionFields
          key={criterion.key}
          criterion={criterion}
          position={index + 1}
          idPrefix={`${idPrefix}-criterion-${criterion.key}`}
          onChange={(next) =>
            update({ criteria: criteria.map((entry) => (entry.key === next.key ? next : entry)) })
          }
          onRemove={() => update({ criteria: criteria.filter(({ key }) => key !== criterion.key) })}
        />
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => update({ criteria: [...criteria, newRubricCriterion()] })}
      >
        <Plus />
        {translate('fork.loops.adaptive.rubric.add', 'Add criterion')}
      </Button>
      <MinimumField rubric={shown} onChange={(minimumScored) => update({ minimumScored })} />
      {criteria.length > 0 ? (
        <WholeRubricOptions rubric={shown} idPrefix={idPrefix} update={update} />
      ) : null}
      {error === null ? null : <p className="text-xs text-destructive">{error}</p>}
      {problem === null ? null : <p className="text-xs text-destructive">{problem}</p>}
    </section>
  )
}
