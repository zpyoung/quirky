import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import type { ApprovalCategory } from '../../../../shared/public-rpc/public-method-spec'
import type { SettingsSearchEntry } from './settings-search'

type ApprovalCopy = SettingsSearchEntry & { targetSectionId: string }
type ApprovalRowCopy = ApprovalCopy & { category: ApprovalCategory }

export const getAgentApprovalsCopy = createLocalizedCatalog(() => {
  const section: ApprovalCopy = {
    title: translate('settings.agents.approvals.title', 'Approvals'),
    description: translate(
      'settings.agents.approvals.description',
      'Choose which actions an agent can confirm on its own and which need your answer first.'
    ),
    targetSectionId: 'agent-approvals'
  }
  const rows = [
    {
      category: 'workspace-delete',
      title: translate('settings.agents.approvals.workspaceDelete', 'Workspace deletion'),
      description: translate(
        'settings.agents.approvals.workspaceDeleteDescription',
        'Removing a workspace and its worktree.'
      )
    },
    {
      category: 'file-overwrite-delete',
      title: translate(
        'settings.agents.approvals.fileOverwriteDelete',
        'File overwrite or deletion'
      ),
      description: translate(
        'settings.agents.approvals.fileOverwriteDeleteDescription',
        'Replacing or removing files in a workspace.'
      )
    },
    {
      category: 'chat-discard-rewind',
      title: translate('settings.agents.approvals.chatDiscardRewind', 'Chat discard or rewind'),
      description: translate(
        'settings.agents.approvals.chatDiscardRewindDescription',
        'Discarding a chat or rewinding it to an earlier turn.'
      )
    },
    {
      category: 'permission-answers',
      title: translate('settings.agents.approvals.permissionAnswers', 'Permission answers'),
      description: translate(
        'settings.agents.approvals.permissionAnswersDescription',
        'Answering permission requests from other agents.'
      )
    },
    {
      category: 'security-settings',
      title: translate('settings.agents.approvals.securitySettings', 'Security-relevant settings'),
      description: translate(
        'settings.agents.approvals.securitySettingsDescription',
        'Changing settings that widen what agents are allowed to do.'
      )
    }
  ] as const
  return {
    section,
    rows: rows.map<ApprovalRowCopy>((row) => ({
      ...row,
      targetSectionId: `${section.targetSectionId}-${row.category}`
    }))
  }
})
