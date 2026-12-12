import React from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { translate } from '@/i18n/i18n'

export type WorkflowEditorMode = 'visual' | 'yaml'

type WorkflowEditorHeaderProps = {
  /** Null while the file cannot be read as a workflow, so there is no name to edit. */
  name: string | null
  claimsIssue: boolean | null
  liveRev: number | null
  mode: WorkflowEditorMode
  testing: boolean
  isDirty: boolean
  canSave: boolean
  saving: boolean
  canTest: boolean
  onNameChange: (name: string) => void
  onClaimsIssueChange: (claimsIssue: boolean) => void
  onModeChange: (mode: WorkflowEditorMode) => void
  onToggleTest: () => void
  onDiscard: () => void
  onSave: () => void
  onCancel: () => void
}

/** Name, Also runs, Visual and YAML views, Test workflow and Save for one workflow. */
export function WorkflowEditorHeader({
  name,
  claimsIssue,
  liveRev,
  mode,
  testing,
  isDirty,
  canSave,
  saving,
  canTest,
  onNameChange,
  onClaimsIssueChange,
  onModeChange,
  onToggleTest,
  onDiscard,
  onSave,
  onCancel
}: WorkflowEditorHeaderProps): React.JSX.Element {
  return (
    <div
      data-slot="workflow-editor-header"
      className="flex flex-wrap items-center gap-2 border-b border-border pb-3"
    >
      <Input
        value={name ?? ''}
        disabled={name === null || testing}
        aria-label={translate('issues.workflows.editor.name', 'Workflow name')}
        className="h-8 w-64 font-semibold"
        onChange={(event) => onNameChange(event.target.value)}
      />
      {liveRev !== null ? (
        <Badge variant="outline">
          {translate('issues.workflows.editor.rev', 'rev {{rev}}', { rev: liveRev })}
        </Badge>
      ) : null}
      {testing ? (
        <Badge variant="secondary">
          {translate('issues.workflows.editor.testMode', 'Test mode · nothing is started')}
        </Badge>
      ) : null}
      <span className="grow" />

      {testing ? null : (
        <>
          <Tabs
            value={mode}
            onValueChange={(next) => {
              if (next === 'visual' || next === 'yaml') {
                onModeChange(next)
              }
            }}
          >
            <TabsList aria-label={translate('issues.workflows.editor.view', 'Editor view')}>
              <TabsTrigger value="visual">
                <span className="text-xs">
                  {translate('issues.workflows.editor.visual', 'Visual')}
                </span>
              </TabsTrigger>
              <TabsTrigger value="yaml">
                <span className="text-xs">{translate('issues.workflows.editor.yaml', 'YAML')}</span>
              </TabsTrigger>
            </TabsList>
          </Tabs>
          <div className="flex items-center gap-2">
            <Switch
              id="workflow-also-runs"
              checked={claimsIssue === false}
              disabled={claimsIssue === null}
              onCheckedChange={(alsoRuns) => onClaimsIssueChange(!alsoRuns)}
            />
            <Label htmlFor="workflow-also-runs" className="text-xs">
              {translate('issues.workflows.editor.alsoRuns', 'Also runs')}
            </Label>
          </div>
        </>
      )}

      <Button type="button" variant="outline" size="sm" disabled={!canTest} onClick={onToggleTest}>
        {testing
          ? translate('issues.workflows.editor.exitTest', 'Exit test')
          : translate('issues.workflows.editor.test', 'Test workflow…')}
      </Button>
      {testing ? null : (
        <>
          {isDirty ? (
            <Button type="button" variant="outline" size="sm" onClick={onDiscard}>
              {translate('issues.workflows.editor.discard', 'Discard changes')}
            </Button>
          ) : null}
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
            {translate('issues.workflows.editor.cancel', 'Cancel')}
          </Button>
          <Button type="button" size="sm" disabled={!canSave} onClick={onSave}>
            {saving
              ? translate('issues.workflows.editor.saving', 'Saving…')
              : translate('issues.workflows.editor.save', 'Save')}
          </Button>
        </>
      )}
    </div>
  )
}
