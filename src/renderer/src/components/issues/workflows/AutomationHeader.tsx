import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { translate } from '@/i18n/i18n'
import { issueWorkflowsSettingsSet } from '@/runtime/runtime-issue-workflows-client'
import { useAppStore } from '@/store'
import { NumberField } from '../../settings/SettingsFormControls'
import type { WorkflowHostSettings } from '../../../../../shared/issues/workflows/workflow-run-types'
import { workflowActionErrorText } from './workflow-run-actions'
import { WorkflowWarningNotice } from './workflow-editor-notice'
import { useWorkflowEditorTarget } from './workflow-editor-target'

const HOST_MAX_ACTIVE_LIMIT = 100

type AutomationHeaderProps = {
  targetKey: string
  title: string
  settings: WorkflowHostSettings | null
}

/** The pause switch and host-wide cap, with the choices for resuming while automation is paused. */
export function AutomationHeader({
  targetKey,
  title,
  settings
}: AutomationHeaderProps): React.JSX.Element {
  const host = useWorkflowEditorTarget(targetKey)
  const refresh = useAppStore((state) => state.refreshIssueWorkflowsTarget)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const apply = async (params: Parameters<typeof issueWorkflowsSettingsSet>[1]): Promise<void> => {
    if (!host) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      await issueWorkflowsSettingsSet(host.client, params)
      await refresh(targetKey)
    } catch (failure) {
      setError(workflowActionErrorText(failure))
    } finally {
      setBusy(false)
    }
  }

  const paused = settings?.paused ?? false
  return (
    <div data-slot="automation-header" className="flex flex-col gap-3 border-b border-border p-4">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <h1 className="text-base font-semibold">
          {translate('issues.workflows.automation.title', 'Automation')}
          <span className="ml-2 text-sm font-normal text-muted-foreground">· {title}</span>
        </h1>
        <span className="grow" />
        <div className="flex items-center gap-2">
          <Switch
            id="automation-pause"
            checked={paused}
            disabled={!settings || busy || paused}
            onCheckedChange={(next) => {
              if (next) {
                void apply({ paused: true })
              }
            }}
          />
          <Label htmlFor="automation-pause" className="text-xs">
            {translate('issues.workflows.automation.pause', 'Pause issue automation')}
          </Label>
        </div>
        {settings ? (
          <NumberField
            label={translate(
              'issues.workflows.automation.hostMax',
              'Max active runs, all projects'
            )}
            value={settings.hostMaxActive}
            min={1}
            max={HOST_MAX_ACTIVE_LIMIT}
            integer
            disabled={busy}
            suffix={translate('issues.workflows.automation.activeOnHost', '{{count}} active', {
              count: settings.activeOnHost
            })}
            className="gap-3 py-0"
            onChange={(hostMaxActive) => void apply({ hostMaxActive })}
          />
        ) : null}
      </div>
      {paused && settings ? (
        <WorkflowWarningNotice
          slot="automation-paused-notice"
          actions={
            <>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void apply({ paused: false, onResume: 'start' })}
              >
                {translate(
                  'issues.workflows.automation.resumeStart',
                  'Resume and start held matches'
                )}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void apply({ paused: false, onResume: 'dismiss' })}
              >
                {translate('issues.workflows.automation.resumeDismiss', 'Resume and dismiss them')}
              </Button>
            </>
          }
        >
          {translate(
            'issues.workflows.automation.pausedNotice',
            'Issue automation is paused. {{active}} runs already active keep going. {{held}} new matches are held until you resume.',
            { active: settings.activeOnHost, held: settings.heldByPause }
          )}
        </WorkflowWarningNotice>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}
