import React from 'react'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { translate } from '@/i18n/i18n'
import type { PipelineEditorMode } from './pipeline-library-draft'

export function PipelineEditorModeToggle({
  value,
  onChange
}: {
  value: PipelineEditorMode
  onChange: (next: PipelineEditorMode) => void
}): React.JSX.Element {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      value={value}
      aria-label={translate('settings.pipelines.editorMode', 'Editor view')}
      onValueChange={(next) => {
        if (next === 'form' || next === 'yaml') {
          onChange(next)
        }
      }}
    >
      <ToggleGroupItem value="form">
        {translate('settings.pipelines.viewForm', 'Form')}
      </ToggleGroupItem>
      <ToggleGroupItem value="yaml">
        {translate('settings.pipelines.viewYaml', 'YAML')}
      </ToggleGroupItem>
    </ToggleGroup>
  )
}
