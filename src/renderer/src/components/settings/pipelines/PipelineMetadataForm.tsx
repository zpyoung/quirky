import React from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { translate } from '@/i18n/i18n'
import type { PipelineDefinition } from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import { ISSUE_KINDS, type IssueKind } from '../../../../../shared/issues/issue-types'

export function PipelineMetadataForm({
  definition,
  filePath,
  onChange
}: {
  definition: PipelineDefinition
  filePath: string
  onChange: (nextDef: PipelineDefinition) => void
}): React.JSX.Element {
  const toggleIssueKind = (kind: IssueKind): void => {
    const exists = definition.defaultFor.includes(kind)
    onChange({
      ...definition,
      defaultFor: exists
        ? definition.defaultFor.filter((item) => item !== kind)
        : [...definition.defaultFor, kind]
    })
  }

  return (
    <div
      data-slot="pipeline-meta"
      className="grid grid-cols-1 gap-4 rounded-lg border border-border/70 bg-muted/20 p-4 md:grid-cols-2"
    >
      <div className="space-y-1.5">
        <Label htmlFor="pipeline-meta-name">
          {translate('settings.pipelines.meta.name', 'Name')}
        </Label>
        <Input
          id="pipeline-meta-name"
          aria-label={translate('settings.pipelines.meta.name', 'Name')}
          value={definition.name}
          placeholder={translate('settings.pipelines.meta.namePlaceholder', 'e.g. Hotfix')}
          onChange={(event) => onChange({ ...definition, name: event.target.value })}
        />
        <p className="truncate font-mono text-2xs text-muted-foreground">{filePath}</p>
      </div>
      <div className="space-y-1.5">
        <Label>{translate('settings.pipelines.meta.defaultFor', 'Default for issue kinds')}</Label>
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {ISSUE_KINDS.map((kind) => {
            const active = definition.defaultFor.includes(kind)
            return (
              <Button
                key={kind}
                type="button"
                size="xs"
                variant={active ? 'default' : 'outline'}
                aria-pressed={active}
                data-issue-kind={kind}
                onClick={() => toggleIssueKind(kind)}
              >
                <span className="font-mono">{kind}</span>
              </Button>
            )
          })}
        </div>
        <p className="text-2xs text-muted-foreground">
          {translate(
            'settings.pipelines.meta.defaultForDescription',
            'Preselected in New workstream for these kinds. One pipeline per kind.'
          )}
        </p>
      </div>
      <div className="space-y-1.5 md:col-span-2">
        <Label htmlFor="pipeline-meta-description">
          {translate('settings.pipelines.meta.description', 'Description')}
        </Label>
        <Input
          id="pipeline-meta-description"
          aria-label={translate('settings.pipelines.meta.description', 'Description')}
          value={definition.description}
          placeholder={translate(
            'settings.pipelines.meta.descriptionPlaceholder',
            'Short summary of when to use this pipeline'
          )}
          onChange={(event) => onChange({ ...definition, description: event.target.value })}
        />
      </div>
    </div>
  )
}
