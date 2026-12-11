import { getAutomationsSettingsSearchEntries } from '@/components/settings/automations-settings-search'
import { getBrowserPaneCombinedSearchEntries } from '@/components/settings/browser-pane-search'
import { getCommitMessageAiPaneSearchEntries } from '@/components/settings/commit-message-ai-search'
import { getFloatingWorkspaceSearchEntries } from '@/components/settings/floating-workspace-search'
import { getGitProviderApiBudgetSearchEntries } from '@/components/settings/git-provider-api-budget-search'
import { getGitPaneSearchEntries } from '@/components/settings/git-search'
import { getMobileEmulatorSearchEntries } from '@/components/settings/mobile-emulator-search'
import { getQuickCommandsPaneSearchEntries } from '@/components/settings/quick-commands-search'
import { getForkSessionHandoffNavSections } from '@/components/settings/fork-session-handoff/handoff-settings-nav-section'
import { getTasksPaneSearchEntries } from '@/components/settings/tasks-search'
import { translate } from '@/i18n/i18n'
import type { SettingsNavSection } from '@/lib/settings-navigation-types'
import {
  CalendarClock,
  History,
  GitBranch,
  Globe,
  ListChecks,
  PanelsTopLeft,
  Play,
  SquareTerminal,
  TabletSmartphone,
  Workflow
} from 'lucide-react'
import type { SettingsNavigationBuildOptions } from './settings-navigation-build-options'

export function buildWorkflowSettingsSections(
  { isWebClient }: SettingsNavigationBuildOptions,
  terminalPaneSearchEntries: SettingsNavSection['searchEntries']
): SettingsNavSection[] {
  const showDesktopOnlySettings = !isWebClient
  return [
    {
      id: 'automations',
      title: translate('auto.hooks.useSettingsNavigationMetadata.automationsTitle', 'Automations'),
      description: translate(
        'auto.hooks.useSettingsNavigationMetadata.automationsDescription',
        'Schedule agent work and choose whether Automations appears in the sidebar.'
      ),
      icon: CalendarClock,
      searchEntries: getAutomationsSettingsSearchEntries(),
      group: 'workflows'
    },
    {
      id: 'pipelines',
      title: translate('settings.pipelines.title', 'Pipelines'),
      description: translate(
        'settings.pipelines.description',
        'Define workstream stages, casts, gates, rounds, and skip conditions.'
      ),
      icon: Workflow,
      searchEntries: [
        {
          title: translate('settings.pipelines.search.stages', 'Pipeline stages and gates'),
          description: translate(
            'settings.pipelines.search.stagesDescription',
            'Configure workstream stages, agent casts, evidence gates, rounds, handoffs, skip conditions, and limits.'
          ),
          keywords: [
            translate('auto.hooks.settings.navigation.workflow.sections.4092961eeb', 'pipeline'),
            translate('auto.hooks.settings.navigation.workflow.sections.963b47946e', 'stages'),
            translate('auto.hooks.settings.navigation.workflow.sections.7bb09b9bb4', 'gate'),
            translate('auto.hooks.settings.navigation.workflow.sections.162c795139', 'rounds'),
            translate('auto.hooks.settings.navigation.workflow.sections.e4cec444d8', 'cast'),
            translate('auto.hooks.settings.navigation.workflow.sections.9f062e0563', 'yaml'),
            translate('auto.hooks.settings.navigation.workflow.sections.e6a345b6ad', 'limits')
          ]
        }
      ],
      group: 'workflows'
    },
    {
      id: 'session-history',
      title: translate('sessionHistory.settings.title', 'Agent Session Search'),
      description: translate(
        'sessionHistory.settings.description',
        'Search everything your agents have said and done, on this computer and on any paired Quirky server.'
      ),
      icon: History,
      searchEntries: [
        {
          title: translate('sessionHistory.settings.indexComputers', 'Search inside sessions'),
          description: translate(
            'sessionHistory.settings.searchDescription',
            'Turn on session search for this computer and paired servers, or clear search data.'
          )
        }
      ],
      group: 'workflows'
    },
    {
      id: 'git',
      title: translate(
        'auto.hooks.useSettingsNavigationMetadata.09607cb0fe',
        'Git & Source Control'
      ),
      description: translate(
        'auto.hooks.useSettingsNavigationMetadata.ab4b21b58e',
        'Branch naming, base refs, and Git AI Author.'
      ),
      icon: GitBranch,
      // Why: Git AI Author is rendered inside Git, so shared
      // metadata must search both surfaces wherever Git appears.
      searchEntries: [
        ...getGitPaneSearchEntries(),
        ...getCommitMessageAiPaneSearchEntries(),
        ...getGitProviderApiBudgetSearchEntries()
      ],
      group: 'workflows'
    },
    {
      id: 'tasks',
      title: translate('auto.hooks.useSettingsNavigationMetadata.85f4fd7710', 'Task Sources'),
      description: translate(
        'auto.hooks.useSettingsNavigationMetadata.tasksDescription',
        'Connect providers, install the Linear skill, and choose what appears in Tasks.'
      ),
      icon: ListChecks,
      searchEntries: getTasksPaneSearchEntries(),
      group: 'workflows'
    },
    {
      id: 'terminal',
      title: translate('auto.hooks.useSettingsNavigationMetadata.a9fb10afca', 'Terminal'),
      description: translate(
        'auto.hooks.useSettingsNavigationMetadata.c33bfd664c',
        'Shells, renderer, sessions, and terminal behavior.'
      ),
      icon: SquareTerminal,
      searchEntries: terminalPaneSearchEntries,
      group: 'workflows'
    },
    {
      id: 'quick-commands',
      title: translate('auto.hooks.useSettingsNavigationMetadata.3fc3db144f', 'Quick Commands'),
      description: translate(
        'auto.hooks.useSettingsNavigationMetadata.42ae40842f',
        'Saved terminal commands, scoped globally or per project.'
      ),
      icon: Play,
      searchEntries: getQuickCommandsPaneSearchEntries(),
      group: 'workflows'
    },
    ...getForkSessionHandoffNavSections(),
    ...(showDesktopOnlySettings
      ? [
          {
            id: 'browser',
            title: translate('auto.hooks.useSettingsNavigationMetadata.8c197f74a1', 'Browser'),
            description: translate(
              'auto.hooks.useSettingsNavigationMetadata.e815fd01bd',
              'Home page, link routing, and session cookies.'
            ),
            icon: Globe,
            searchEntries: getBrowserPaneCombinedSearchEntries(),
            group: 'workflows'
          }
        ]
      : []),
    ...(showDesktopOnlySettings
      ? [
          {
            id: 'mobile-emulator',
            title: translate(
              'auto.hooks.useSettingsNavigationMetadata.1e761cff2b',
              'Mobile Emulator'
            ),
            description: translate(
              'auto.hooks.useSettingsNavigationMetadata.3d65d3f1b9',
              'Configure mobile emulator support for Quirky and coding agents.'
            ),
            icon: TabletSmartphone,
            searchEntries: getMobileEmulatorSearchEntries(),
            group: 'workflows'
          }
        ]
      : []),
    {
      id: 'floating-workspace',
      title: translate('auto.hooks.useSettingsNavigationMetadata.65b19f5bde', 'Floating Workspace'),
      description: showDesktopOnlySettings
        ? translate(
            'auto.hooks.useSettingsNavigationMetadata.2d0659f6f0',
            'Global terminal, browser, and markdown tabs.'
          )
        : translate(
            'auto.hooks.useSettingsNavigationMetadata.floatingWorkspaceWebDescription',
            'Global terminal and markdown tabs.'
          ),
      icon: PanelsTopLeft,
      searchEntries: getFloatingWorkspaceSearchEntries({
        includeBrowser: showDesktopOnlySettings
      }),
      group: 'workflows'
    }
  ]
}
