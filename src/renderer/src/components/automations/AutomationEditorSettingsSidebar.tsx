import { translate } from '@/i18n/i18n'
import { isValidAutomationSchedule } from '../../../../shared/automation-schedule-parsing'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { QuirkyHooks } from '../../../../shared/quirky-yaml-hook-types'
import type { ProjectHostSetup } from '../../../../shared/project-types'
import type { Repo } from '../../../../shared/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import type { AgentCatalogEntry } from '@/lib/agent-catalog'
import type { AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { AUTOMATION_EDITOR_SECTION_LABEL_CLASS, Field } from './automation-page-parts'
import { AutomationAgentLaunchFields } from './fork-automation-launch-settings/AutomationAgentLaunchFields'
import type { AutomationLaunchOverridesGate } from './fork-automation-launch-settings/automation-launch-overrides-gate'
import { AutomationMissedRunGraceField } from './AutomationMissedRunGraceField'
import { AutomationPrecheckFields } from './AutomationPrecheckFields'
import AutomationProjectCombobox from './AutomationProjectCombobox'
import { AutomationSchedulePicker } from './AutomationSchedulePicker'
import { AutomationSessionField } from './AutomationSessionField'
import { AutomationSetupDecisionField } from './AutomationSetupDecisionField'
import { AutomationWorkspaceField } from './AutomationWorkspaceField'
import { AutomationDestinationField } from './AutomationDestinationField'
import { AutomationExtraAgentArgsField } from './AutomationExtraAgentArgsField'
import type { AutomationCreateDestinationControl } from './use-automation-create-destination'
import type { AutomationDraft } from './AutomationEditorDialog'

const SETTINGS_SIDEBAR_CLASS =
  'flex w-[320px] shrink-0 flex-col overflow-auto border-l border-border/50 bg-muted/20 px-5 py-5 scrollbar-sleek @max-[35rem]:w-full @max-[35rem]:overflow-visible @max-[35rem]:border-t @max-[35rem]:border-l-0'

type AutomationEditorSettingsSidebarProps = {
  /** The host picker: where a create lands, or the host an edit can move the record to. */
  destination?: AutomationCreateDestinationControl
  repos: readonly Repo[]
  projectHostSetups: readonly ProjectHostSetup[]
  automationYamlHooksByRepoKey: Record<string, QuirkyHooks | null>
  getAutomationHooksCacheKey: (repoId: string) => string
  repoMap: Map<string, Repo>
  worktrees: Worktree[]
  settings: GlobalSettings | null
  draft: AutomationDraft
  visibleAgents: AgentCatalogEntry[]
  launchOverridesGate: AutomationLaunchOverridesGate
  agentTarget?: AgentDetectionTarget
  allowChat?: boolean
  pickerTriggerClassName: string
  segmentedGroupClassName: string
  segmentedItemClassName: string
  onProjectChange: (projectId: string) => void
  getRepoHostLabel?: (repo: Repo) => string | null | undefined
  allowAddProject?: boolean
  onDraftChange: (updater: (current: AutomationDraft) => AutomationDraft) => void
  onSetupDecisionTouched: () => void
}

export function AutomationEditorSettingsSidebar({
  destination,
  repos,
  projectHostSetups,
  automationYamlHooksByRepoKey,
  getAutomationHooksCacheKey,
  repoMap,
  worktrees,
  settings,
  draft,
  visibleAgents,
  launchOverridesGate,
  agentTarget,
  allowChat,
  pickerTriggerClassName,
  segmentedGroupClassName,
  segmentedItemClassName,
  onProjectChange,
  getRepoHostLabel,
  allowAddProject,
  onDraftChange,
  onSetupDecisionTouched
}: AutomationEditorSettingsSidebarProps): React.JSX.Element {
  return (
    <aside className={SETTINGS_SIDEBAR_CLASS}>
      <div className="flex flex-col">
        <div className="mb-4 flex flex-col gap-5">
          <AutomationAgentLaunchFields
            draft={draft}
            settings={settings}
            visibleAgents={visibleAgents}
            pickerTriggerClassName={pickerTriggerClassName}
            launchOverridesGate={launchOverridesGate}
            target={agentTarget}
            allowChat={allowChat}
            onDraftChange={onDraftChange}
          />
          {draft.launchSurface !== 'chat' && (
            <AutomationExtraAgentArgsField draft={draft} onDraftChange={onDraftChange} />
          )}
        </div>
        {destination ? (
          <div className="mb-4">
            <AutomationDestinationField
              control={destination}
              labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS}
            />
          </div>
        ) : null}
        <Field
          className="mb-4"
          labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS}
          label={translate(
            'auto.components.automations.AutomationEditorDialog.02d351877e',
            'Project'
          )}
        >
          <AutomationProjectCombobox
            repos={repos}
            value={draft.projectId}
            onValueChange={onProjectChange}
            placeholder={translate(
              'auto.components.automations.AutomationEditorDialog.0d17f4ca8f',
              'Select project'
            )}
            triggerClassName={`h-9 w-full min-w-0 ${pickerTriggerClassName}`}
            getRepoHostLabel={getRepoHostLabel}
            allowAddProject={allowAddProject}
          />
        </Field>
        <div className="mb-4">
          <AutomationWorkspaceField
            draft={draft}
            worktrees={worktrees}
            repoMap={repoMap}
            pickerTriggerClassName={pickerTriggerClassName}
            segmentedGroupClassName={segmentedGroupClassName}
            segmentedItemClassName={segmentedItemClassName}
            onDraftChange={onDraftChange}
          />
        </div>
        {draft.launchSurface !== 'chat' && (
          <div className="mb-4">
            <AutomationSessionField
              draft={draft}
              toggleGroupClassName={segmentedGroupClassName}
              toggleItemClassName={segmentedItemClassName}
              onDraftChange={onDraftChange}
            />
          </div>
        )}
        <Field
          className="mb-4"
          labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS}
          label={translate(
            'auto.components.automations.AutomationEditorDialog.c4b19094c2',
            'Schedule'
          )}
        >
          <AutomationSchedulePicker
            draft={draft}
            validateAdvancedSchedule={isValidAutomationSchedule}
            onDraftChange={onDraftChange}
          />
        </Field>
        <div className="mb-4">
          <AutomationMissedRunGraceField
            disabled={false}
            draft={draft}
            pickerTriggerClassName={pickerTriggerClassName}
            onDraftChange={onDraftChange}
          />
        </div>
        <div className="mb-4">
          <div className="flex flex-col gap-5">
            <AutomationPrecheckFields
              disabled={false}
              draft={draft}
              pickerTriggerClassName={pickerTriggerClassName}
              onDraftChange={onDraftChange}
            />
          </div>
        </div>
        <AutomationSetupDecisionField
          draft={draft}
          repos={repos}
          projectHostSetups={projectHostSetups}
          yamlHooks={automationYamlHooksByRepoKey[getAutomationHooksCacheKey(draft.projectId)]}
          onDraftChange={onDraftChange}
          onSetupDecisionTouched={onSetupDecisionTouched}
        />
      </div>
    </aside>
  )
}
