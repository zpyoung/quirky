import React from 'react'
import { AlertCircle } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type {
  PipelineStage,
  PipelineValidationIssue
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import { formatIssueLine } from './pipeline-library-draft'

export function PipelineValidationBanner({
  fileName,
  issues,
  stages
}: {
  fileName: string
  issues: readonly PipelineValidationIssue[]
  stages: readonly PipelineStage[]
}): React.JSX.Element | null {
  if (issues.length === 0) {
    return null
  }
  return (
    <div
      role="alert"
      data-slot="pipeline-validation-banner"
      className="flex items-start gap-2.5 rounded-lg border border-destructive/50 bg-destructive/10 px-3.5 py-2.5 text-xs text-foreground"
    >
      <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="space-y-1">
        <p className="font-medium">
          <span className="font-semibold text-destructive">
            {fileName}
            {translate(
              'auto.components.settings.pipelines.PipelinesSettingsSection.12c601decb',
              ' has '
            )}
            {issues.length}{' '}
            {issues.length === 1
              ? translate(
                  'auto.components.settings.pipelines.PipelinesSettingsSection.3d98117bc8',
                  'error'
                )
              : translate(
                  'auto.components.settings.pipelines.PipelinesSettingsSection.e3797760a5',
                  'errors'
                )}
            .
          </span>{' '}
          {issues.map((issue) => formatIssueLine(issue, stages)).join(' ')}
        </p>
        <p className="text-muted-foreground">
          {translate(
            'settings.pipelines.invalidNote',
            "This pipeline can't be picked for new workstreams until it's fixed. Running workstreams keep their own copy and aren't affected."
          )}
        </p>
      </div>
    </div>
  )
}
