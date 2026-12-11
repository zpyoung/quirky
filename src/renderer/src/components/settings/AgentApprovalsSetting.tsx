import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { ApprovalCategory } from '../../../../shared/public-rpc/public-method-spec'
import { translate } from '@/i18n/i18n'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSubsectionHeader
} from './SettingsFormControls'
import { getAgentApprovalsCopy } from './agent-approvals-copy'

type ApprovalPolicy = GlobalSettings['agentApprovalPolicy']
type ApprovalChoice = ApprovalPolicy[ApprovalCategory]

type AgentApprovalsSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

const DEFAULT_APPROVAL_POLICY: ApprovalPolicy = {
  'workspace-delete': 'agent',
  'file-overwrite-delete': 'agent',
  'chat-discard-rewind': 'agent',
  'permission-answers': 'agent',
  'security-settings': 'agent'
}

/** Per category, whether an agent calling the Quirky API may confirm the action itself or must ask you first. */
export function AgentApprovalsSetting({
  settings,
  updateSettings
}: AgentApprovalsSettingProps): React.JSX.Element {
  // a remote host running an older Quirky has no policy yet, which means every category is 'agent'
  const policy: ApprovalPolicy = { ...DEFAULT_APPROVAL_POLICY, ...settings.agentApprovalPolicy }
  const { section, rows } = getAgentApprovalsCopy()
  const options: readonly { value: ApprovalChoice; label: string }[] = [
    {
      value: 'agent',
      label: translate('settings.agents.approvals.agentMayConfirm', 'Agent may confirm')
    },
    { value: 'ask', label: translate('settings.agents.approvals.askMe', 'Ask me') }
  ]
  return (
    <section id={section.targetSectionId} className="space-y-1">
      <SettingsSubsectionHeader title={section.title} description={section.description} />
      <div className="divide-y divide-border/60">
        {rows.map(({ category, title, description, targetSectionId }) => (
          <SettingsRow
            key={category}
            id={targetSectionId}
            label={title}
            description={description}
            control={
              <SettingsSegmentedControl<ApprovalChoice>
                value={policy[category]}
                onChange={(next) =>
                  updateSettings({ agentApprovalPolicy: { ...policy, [category]: next } })
                }
                ariaLabel={title}
                size="sm"
                options={options}
              />
            }
          />
        ))}
      </div>
    </section>
  )
}
