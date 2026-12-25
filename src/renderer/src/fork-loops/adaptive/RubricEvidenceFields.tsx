import { translate } from '@/i18n/i18n'
import type { RubricEvidenceKind } from '../../../../shared/fork-loops/rubric-assessment'
import { SelectField } from '../LoopLabeledFields'
import { hasPath, type RubricEvidenceDraft } from './rubric-draft'
import { rubricSourceLabel } from './rubric-evidence-text'
import { RubricTextField } from './RubricTextField'

const SOURCES: readonly RubricEvidenceKind[] = ['diff', 'text', 'test-report', 'screenshot']

export function RubricSourceField({
  evidence,
  onChange
}: {
  evidence: RubricEvidenceDraft
  onChange: (patch: Partial<RubricEvidenceDraft>) => void
}): React.JSX.Element {
  return (
    <SelectField
      label={translate('fork.loops.adaptive.rubric.evidence', 'Judged from')}
      value={evidence.source}
      options={SOURCES.map((source) => ({ value: source, label: rubricSourceLabel(source) }))}
      onChange={(value) => {
        const source = SOURCES.find((candidate) => candidate === value)
        if (source) {
          onChange({ source })
        }
      }}
    />
  )
}

/** Where the evidence is, for the kinds that are a file. */
export function RubricPathField({
  id,
  evidence,
  onChange
}: {
  id: string
  evidence: RubricEvidenceDraft
  onChange: (patch: Partial<RubricEvidenceDraft>) => void
}): React.JSX.Element | null {
  return hasPath(evidence.source) ? (
    <div className="space-y-1">
      <RubricTextField
        id={id}
        label={translate('fork.loops.adaptive.rubric.path', 'File path in the workspace')}
        value={evidence.path}
        onChange={(path) => onChange({ path })}
      />
      {evidence.source === 'screenshot' && (
        <p className="text-xs text-muted-foreground">
          {translate(
            'fork.loops.adaptive.rubric.screenshotHint',
            "PNG, JPEG or WebP, up to 3 MB. Quirky can't remove secrets from a picture. The judge may get a large one made smaller, which can blur small text."
          )}
        </p>
      )}
    </div>
  ) : null
}
