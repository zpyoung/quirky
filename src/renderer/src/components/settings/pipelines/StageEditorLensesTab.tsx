import React from 'react'
import { translate } from '@/i18n/i18n'
import type {
  PipelineStage,
  PipelineValidationIssue
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import { LensListEditor } from './LensListEditor'

export function StageEditorLensesTab({
  stage,
  issues,
  availableSkills,
  onChange
}: {
  stage: PipelineStage
  issues: readonly PipelineValidationIssue[]
  availableSkills: readonly string[]
  onChange: (nextStage: PipelineStage) => void
}): React.JSX.Element | null {
  const config = stage.review
  if (!config) {
    return null
  }
  return (
    <div className="space-y-4">
      {issues.length > 0 ? (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {issues.map((i) => i.message).join(' ')}
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {translate(
          'settings.pipelines.lenses.description',
          'Lenses run in parallel, one check session each. Each lens must differ in model family from every author of the code under review.'
        )}
      </p>
      <LensListEditor
        lenses={config.lenses}
        availableSkills={availableSkills}
        onChange={(lenses) => onChange({ ...stage, review: { ...config, lenses } })}
      />
    </div>
  )
}
