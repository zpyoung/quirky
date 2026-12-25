import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { createBrowserUuid } from '@/lib/browser-uuid'
import { SelectField, TextField } from '../LoopSetupAdvancedFields'
import { UnavailableSettingRow } from './UnavailableSettingRow'
import type {
  AdaptiveFieldError,
  RubricCriterionDraft,
  RubricCriterionRole,
  RubricDraft,
  RubricEvidenceSource
} from './adaptive-draft-state'

const ROLES: readonly RubricCriterionRole[] = ['mandatory', 'scored', 'preference']
const SOURCES: readonly RubricEvidenceSource[] = ['diff', 'text', 'test-report']

function roleLabel(role: RubricCriterionRole): string {
  switch (role) {
    case 'mandatory':
      return translate('fork.loops.adaptive.rubric.role.mandatory', 'Must pass')
    case 'scored':
      return translate('fork.loops.adaptive.rubric.role.scored', 'Counts toward the result')
    case 'preference':
      return translate('fork.loops.adaptive.rubric.role.preference', 'Preference only')
  }
}

function sourceLabel(source: RubricEvidenceSource): string {
  switch (source) {
    case 'diff':
      return translate('fork.loops.adaptive.rubric.source.diff', 'The changes')
    case 'text':
      return translate('fork.loops.adaptive.rubric.source.text', 'A file')
    case 'test-report':
      return translate('fork.loops.adaptive.rubric.source.testReport', 'Output of the checks')
  }
}

function CriterionFields({
  criterion,
  position,
  idPrefix,
  onChange,
  onRemove
}: {
  criterion: RubricCriterionDraft
  position: number
  idPrefix: string
  onChange: (patch: Partial<RubricCriterionDraft>) => void
  onRemove: () => void
}): React.JSX.Element {
  const id = `${idPrefix}-criterion-${criterion.key}`
  const heading = translate('fork.loops.adaptive.rubric.criterion', 'Criterion {{n}}', {
    n: position
  })
  return (
    <fieldset aria-label={heading} className="space-y-3 rounded-md border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium">{heading}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={translate('fork.loops.adaptive.rubric.remove', 'Remove criterion {{n}}', {
            n: position
          })}
          onClick={onRemove}
        >
          <Trash2 />
        </Button>
      </div>
      <TextField
        id={`${id}-name`}
        label={translate('fork.loops.adaptive.rubric.name', 'What is judged')}
        value={criterion.name}
        onChange={(name) => onChange({ name })}
      />
      <TextField
        id={`${id}-passes`}
        label={translate('fork.loops.adaptive.rubric.passes', 'What a pass looks like')}
        value={criterion.passes}
        onChange={(passes) => onChange({ passes })}
      />
      <TextField
        id={`${id}-fails`}
        label={translate('fork.loops.adaptive.rubric.fails', 'What a failure looks like')}
        value={criterion.fails}
        onChange={(fails) => onChange({ fails })}
      />
      <div className="grid grid-cols-2 gap-3">
        <SelectField
          label={translate('fork.loops.adaptive.rubric.weight', 'Weight')}
          value={criterion.role}
          options={ROLES.map((role) => ({ value: role, label: roleLabel(role) }))}
          onChange={(value) => {
            const role = ROLES.find((candidate) => candidate === value)
            if (role) {
              onChange({ role })
            }
          }}
        />
        <SelectField
          label={translate('fork.loops.adaptive.rubric.evidence', 'Judged from')}
          value={criterion.source}
          options={SOURCES.map((source) => ({ value: source, label: sourceLabel(source) }))}
          onChange={(value) => {
            const source = SOURCES.find((candidate) => candidate === value)
            if (source) {
              onChange({ source })
            }
          }}
        />
      </div>
      {criterion.source === 'text' ? (
        <TextField
          id={`${id}-path`}
          label={translate('fork.loops.adaptive.rubric.path', 'File path in the workspace')}
          value={criterion.path}
          onChange={(path) => onChange({ path })}
        />
      ) : null}
    </fieldset>
  )
}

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

/** The criteria a model judges by. A rubric it can't show is kept, not edited. */
export function RubricCriteriaFields({
  rubric,
  comparesVersions,
  hostJudgesRubrics,
  errors,
  problem,
  idPrefix,
  onChange
}: {
  rubric: RubricDraft
  comparesVersions: boolean
  hostJudgesRubrics: boolean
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
  const criteria = rubric.kind === 'criteria' ? rubric.criteria : []
  const setCriteria = (next: RubricCriterionDraft[]): void =>
    onChange(next.length === 0 ? { kind: 'none' } : { kind: 'criteria', criteria: next })
  return (
    <section aria-label={title} className="space-y-3">
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{title}</h4>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      {rubric.kind === 'stored' ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {translate(
              'fork.loops.adaptive.rubric.stored',
              "This rubric has settings this form can't show. Change it with quirky loop edit --rubric-file."
            )}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onChange({ kind: 'none' })}
          >
            {translate('fork.loops.adaptive.rubric.removeStored', 'Remove rubric')}
          </Button>
        </div>
      ) : (
        <>
          {criteria.map((criterion, index) => (
            <CriterionFields
              key={criterion.key}
              criterion={criterion}
              position={index + 1}
              idPrefix={idPrefix}
              onChange={(patch) =>
                setCriteria(
                  criteria.map((entry) =>
                    entry.key === criterion.key ? { ...entry, ...patch } : entry
                  )
                )
              }
              onRemove={() => setCriteria(criteria.filter(({ key }) => key !== criterion.key))}
            />
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              setCriteria([
                ...criteria,
                {
                  key: createBrowserUuid(),
                  name: '',
                  role: 'mandatory',
                  passes: '',
                  fails: '',
                  source: 'diff',
                  path: ''
                }
              ])
            }
          >
            <Plus />
            {translate('fork.loops.adaptive.rubric.add', 'Add criterion')}
          </Button>
        </>
      )}
      {error === null ? null : <p className="text-xs text-destructive">{error}</p>}
      {problem === null ? null : <p className="text-xs text-destructive">{problem}</p>}
    </section>
  )
}
