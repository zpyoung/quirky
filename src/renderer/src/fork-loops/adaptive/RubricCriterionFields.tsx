import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { RUBRIC_LEVEL_LIMIT } from '../../../../shared/fork-loops/rubric-assessment'
import { CheckboxField, SelectField } from '../LoopLabeledFields'
import {
  newRubricEvidence,
  sharesKind,
  withAddedLevel,
  type RubricCriterionDraft,
  type RubricCriterionRole,
  type RubricEvidenceDraft
} from './rubric-draft'
import { RubricPathField, RubricSourceField } from './RubricEvidenceFields'
import { RubricLevelFields } from './RubricLevelFields'
import { RubricOptionsRow } from './RubricOptionsRow'
import { RubricTextField } from './RubricTextField'

const ROLES: readonly RubricCriterionRole[] = ['mandatory', 'scored', 'preference']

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

type CriterionProps = {
  criterion: RubricCriterionDraft
  idPrefix: string
  onChange: (criterion: RubricCriterionDraft) => void
}

function withEvidence(
  criterion: RubricCriterionDraft,
  key: string,
  patch: Partial<RubricEvidenceDraft>
): RubricCriterionDraft {
  return {
    ...criterion,
    evidence: criterion.evidence.map((entry) =>
      entry.key === key ? { ...entry, ...patch } : entry
    )
  }
}

/** More scores than pass or fail, and more evidence than one thing. */
function CriterionOptions({ criterion, idPrefix, onChange }: CriterionProps): React.JSX.Element {
  const { evidence, levels, takesAny } = criterion
  return (
    <RubricOptionsRow
      title={translate('fork.loops.adaptive.rubric.more', 'More options')}
      inUse={evidence.length > 1}
    >
      {evidence.slice(1).map((entry, index) => {
        const n = index + 2
        return (
          <fieldset
            key={entry.key}
            aria-label={translate('fork.loops.adaptive.rubric.evidenceNumber', 'Evidence {{n}}', {
              n
            })}
            className="space-y-3"
          >
            <div className="flex items-end gap-1">
              <div className="min-w-0 flex-1">
                <RubricSourceField
                  evidence={entry}
                  onChange={(patch) => onChange(withEvidence(criterion, entry.key, patch))}
                />
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="mb-1"
                aria-label={translate(
                  'fork.loops.adaptive.rubric.removeEvidence',
                  'Remove evidence {{n}}',
                  { n }
                )}
                onClick={() =>
                  onChange({
                    ...criterion,
                    evidence: evidence.filter(({ key }) => key !== entry.key)
                  })
                }
              >
                <Trash2 />
              </Button>
            </div>
            <RubricPathField
              id={`${idPrefix}-path-${entry.key}`}
              evidence={entry}
              onChange={(patch) => onChange(withEvidence(criterion, entry.key, patch))}
            />
          </fieldset>
        )
      })}
      {evidence.length > 1 ? (
        <p className="text-xs text-muted-foreground">
          {takesAny && sharesKind(evidence)
            ? translate(
                'fork.loops.adaptive.rubric.takesAnyHint',
                'Files that other criteria read count here too.'
              )
            : translate(
                'fork.loops.adaptive.rubric.needsAll',
                'A pass needs all of this evidence.'
              )}
        </p>
      ) : null}
      {sharesKind(evidence) ? (
        <CheckboxField
          id={`${idPrefix}-takes-any`}
          label={translate('fork.loops.adaptive.rubric.takesAny', 'One of each kind is enough')}
          checked={takesAny}
          onChange={(next) => onChange({ ...criterion, takesAny: next })}
        />
      ) : null}
      <div className="flex flex-wrap gap-2">
        {levels.length < RUBRIC_LEVEL_LIMIT ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => onChange(withAddedLevel(criterion))}
          >
            <Plus />
            {translate('fork.loops.adaptive.rubric.addLevel', 'Add a score')}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() =>
            onChange({ ...criterion, evidence: [...evidence, newRubricEvidence('text')] })
          }
        >
          <Plus />
          {translate('fork.loops.adaptive.rubric.addEvidence', 'Add evidence')}
        </Button>
      </div>
    </RubricOptionsRow>
  )
}

export function RubricCriterionFields({
  position,
  onRemove,
  ...fields
}: CriterionProps & { position: number; onRemove: () => void }): React.JSX.Element {
  const { criterion, idPrefix, onChange } = fields
  const [first] = criterion.evidence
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
      <RubricTextField
        id={`${idPrefix}-name`}
        label={translate('fork.loops.adaptive.rubric.name', 'What is judged')}
        value={criterion.name}
        onChange={(name) => onChange({ ...criterion, name })}
      />
      <RubricLevelFields {...fields} />
      <div className="grid grid-cols-2 gap-3">
        <SelectField
          label={translate('fork.loops.adaptive.rubric.weight', 'Weight')}
          value={criterion.role}
          options={ROLES.map((role) => ({ value: role, label: roleLabel(role) }))}
          onChange={(value) => {
            const role = ROLES.find((candidate) => candidate === value)
            if (role) {
              onChange({ ...criterion, role })
            }
          }}
        />
        <RubricSourceField
          evidence={first}
          onChange={(patch) => onChange(withEvidence(criterion, first.key, patch))}
        />
      </div>
      <RubricPathField
        id={`${idPrefix}-path`}
        evidence={first}
        onChange={(patch) => onChange(withEvidence(criterion, first.key, patch))}
      />
      <CriterionOptions {...fields} />
    </fieldset>
  )
}
