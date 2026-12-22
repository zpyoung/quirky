import { useState } from 'react'
import type { PluginHostListEntry } from '../../../../preload/api-types'
import type { PluginApprovalRow } from '../../../../shared/plugins/plugin-approval'
import { PLUGIN_CHAT_VIEW_KIT_MAJORS } from '../../../../shared/plugins/plugin-chat-view'
import { translate } from '@/i18n/i18n'
import { Checkbox } from '../ui/checkbox'
import { Label } from '../ui/label'
import {
  usePluginApprovalDecision,
  type PluginApprovalDialogProps
} from './plugin-approval-decision'
import {
  PluginApprovalDialogFrame,
  PluginApprovalProblemNotice,
  PluginApprovalSectionLabel,
  PluginApprovalWarning
} from './plugin-approval-dialog-frame'

function viewProblemMessage(row: PluginApprovalRow): string | null {
  switch (row.problem) {
    case 'contract-unsupported':
      return translate(
        'auto.components.settings.PluginApproval.viewKitNeeded',
        'This view needs chat-view@{{value0}}. This Quirky has chat-view@{{value1}}. {{value2}} will use the built-in view until you update Quirky.',
        {
          value0: row.view?.requiresKit,
          value1: Math.max(...PLUGIN_CHAT_VIEW_KIT_MAJORS),
          value2: row.pluginName
        }
      )
    case 'bundled-react':
      return translate(
        'auto.components.settings.PluginApproval.viewBundledReact',
        'This view bundles its own copy of React, so it can’t run. {{value0}} will use the built-in view until the plugin is fixed.',
        { value0: row.pluginName }
      )
    case 'files-missing':
      return translate(
        'auto.components.settings.PluginApproval.viewFilesMissing',
        'This view’s files are missing or unreadable. {{value0}} will use the built-in view until the plugin is fixed.',
        { value0: row.pluginName }
      )
    case 'program-missing':
    case undefined:
      return null
  }
}

function viewScope(row: PluginApprovalRow, agents: readonly PluginApprovalRow[]): string {
  const titles = agents
    .filter((agent) => row.view?.defaultFor.includes(agent.subject.id))
    .map((agent) => agent.title)
  const where = titles.length
    ? translate(
        'auto.components.settings.PluginApproval.viewScopeAgents',
        '{{value0}} chat tabs on this Mac.',
        { value0: titles.join(', ') }
      )
    : translate(
        'auto.components.settings.PluginApproval.viewScopeChosen',
        'Chat tabs you choose it for, on this Mac.'
      )
  return `${where} ${translate(
    'auto.components.settings.PluginApproval.viewScopeOthers',
    'Avatar and your phone keep their own views. You can change this in Settings.'
  )}`
}

function ViewAcknowledgement({
  onChange
}: {
  onChange: (checked: boolean) => void
}): React.JSX.Element {
  const [checked, setChecked] = useState(false)
  return (
    <Label className="items-start leading-5">
      <Checkbox
        checked={checked}
        onCheckedChange={(next) => {
          setChecked(next === true)
          onChange(next === true)
        }}
      />
      {translate(
        'auto.components.settings.PluginApproval.viewAcknowledgement',
        'I trust this plugin to run as Quirky app code'
      )}
    </Label>
  )
}

/** Approves plugin code that runs inside the Quirky window, separately from any agent. */
export function PluginViewApprovalDialog({
  plugin,
  agents,
  ...props
}: PluginApprovalDialogProps & {
  plugin?: PluginHostListEntry
  agents: readonly PluginApprovalRow[]
}): React.JSX.Element {
  const approval = usePluginApprovalDecision(props)
  const { row } = approval
  // Why the fingerprint: a box checked for other code doesn't count for this one.
  const [acknowledged, setAcknowledged] = useState<string | null>(null)
  const problem = viewProblemMessage(row)
  return (
    <PluginApprovalDialogFrame
      title={translate(
        'auto.components.settings.PluginApproval.viewTitle',
        'Let {{value0}} draw its own chats?',
        { value0: row.pluginName }
      )}
      approval={approval}
      plugin={plugin}
      declineLabel={translate(
        'auto.components.settings.PluginApproval.useBuiltin',
        'Use built-in view'
      )}
      approveLabel={translate('auto.components.settings.PluginApproval.allowView', 'Allow view')}
      approveBlocked={Boolean(row.problem) || acknowledged !== row.fingerprint}
      onClose={props.onClose}
    >
      {agents.length > 0 ? (
        <p className="text-sm leading-6 text-muted-foreground">
          {translate(
            'auto.components.settings.PluginApproval.viewSeparate',
            'This is separate from the agent, which works in Quirky’s built-in chat view.'
          )}
        </p>
      ) : null}
      <PluginApprovalWarning>
        <b>
          {translate(
            'auto.components.settings.PluginApproval.viewAppCode',
            'This code runs as part of the Quirky app.'
          )}
        </b>{' '}
        {translate(
          'auto.components.settings.PluginApproval.viewAppCodeDetail',
          'It isn’t sandboxed. It can read every open chat and workspace, and do anything Quirky can do on this Mac. Only allow it if you trust the author as much as you trust Quirky.'
        )}
      </PluginApprovalWarning>
      <div className="space-y-2">
        <PluginApprovalSectionLabel>
          {translate('auto.components.settings.PluginApproval.viewWhere', 'Where it shows')}
        </PluginApprovalSectionLabel>
        <p className="text-sm leading-6 text-muted-foreground">{viewScope(row, agents)}</p>
        <p className="text-sm leading-6 text-muted-foreground">
          {row.view?.linked
            ? translate(
                'auto.components.settings.PluginApproval.viewLinked',
                'You linked this folder yourself, so Quirky asks once. Anyone who can write to it can change the code that runs.'
              )
            : translate(
                'auto.components.settings.PluginApproval.viewAsksAgain',
                'Quirky asks again if the view’s code changes.'
              )}
        </p>
      </div>
      {row.state === 'approved' ? null : (
        <ViewAcknowledgement
          key={row.fingerprint}
          onChange={(checked) => setAcknowledged(checked ? row.fingerprint : null)}
        />
      )}
      {problem ? <PluginApprovalProblemNotice>{problem}</PluginApprovalProblemNotice> : null}
    </PluginApprovalDialogFrame>
  )
}
