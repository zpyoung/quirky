import { useId } from 'react'
import AgentLaunchPicker from '@/components/agent/AgentLaunchPicker'
import type { AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { normalizeAutomationLaunchOverrides } from '../../../../../shared/fork-automation-launch-settings/automation-launch-overrides-migration'
import type { GlobalSettings } from '../../../../../shared/global-settings-types'
import { isTuiAgent } from '../../../../../shared/tui-agent-config'
import type { AgentCatalogEntry } from '@/lib/agent-catalog'
import { translate } from '@/i18n/i18n'
import { AUTOMATION_EDITOR_SECTION_LABEL_CLASS, Field } from '../automation-page-parts'
import type { AutomationLaunchOverridesGate } from './automation-launch-overrides-gate'
import type { AutomationDraft } from '../AutomationEditorDialog'

type AutomationAgentLaunchFieldsProps = {
  draft: AutomationDraft
  settings: GlobalSettings | null
  visibleAgents: AgentCatalogEntry[]
  pickerTriggerClassName: string
  launchOverridesGate: AutomationLaunchOverridesGate
  target?: AgentDetectionTarget
  allowChat?: boolean
  onDraftChange: (updater: (current: AutomationDraft) => AutomationDraft) => void
}

export function AutomationAgentLaunchFields({
  draft,
  settings,
  visibleAgents,
  pickerTriggerClassName,
  launchOverridesGate,
  target,
  allowChat,
  onDraftChange
}: AutomationAgentLaunchFieldsProps): React.JSX.Element {
  const id = useId()
  const chat = draft.launchSurface === 'chat'
  const label = translate('auto.components.automations.AutomationEditorDialog.57b722cbba', 'Agent')
  return (
    <Field labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS} label={label}>
      <AgentLaunchPicker
        id={id}
        ariaLabel={label}
        agents={visibleAgents}
        target={target}
        allowChat={allowChat || chat}
        builtInEnginesOnly
        value={
          chat
            ? { agent: 'chat', engine: draft.agentId, overrides: draft.launchOverrides }
            : { agent: draft.agentId, overrides: draft.launchOverrides }
        }
        onValueChange={(pick) => {
          const agentId = pick.agent === 'chat' ? pick.engine : pick.agent
          if (!isTuiAgent(agentId) || (pick.agent === 'chat' && !allowChat)) {
            return
          }
          onDraftChange((current) => ({
            ...current,
            agentId,
            launchSurface: pick.agent === 'chat' ? 'chat' : undefined,
            launchOverrides:
              launchOverridesGate === 'supported' || pick.agent === 'chat'
                ? (normalizeAutomationLaunchOverrides(pick.overrides) ?? {})
                : current.agentId === agentId
                  ? current.launchOverrides
                  : {},
            reuseSession: pick.agent !== 'chat' && current.reuseSession
          }))
        }}
        defaultAgent={settings?.defaultTuiAgent ?? null}
        triggerClassName={`h-9 w-full min-w-0 ${pickerTriggerClassName}`}
      />
      {launchOverridesGate === 'unsupported' && (
        <p className="text-xs text-muted-foreground">
          {translate(
            'auto.components.automations.AutomationAgentLaunchFields.launchSettingsUnsupported',
            'Update Quirky on the host to pick models and effort here.'
          )}
        </p>
      )}
      {!chat && draft.workspaceMode === 'existing' && draft.reuseSession && (
        <p className="text-xs text-muted-foreground">
          {translate(
            'components.automations.launchPicksFreshSession',
            'These options apply when a fresh session starts.'
          )}
        </p>
      )}
    </Field>
  )
}
