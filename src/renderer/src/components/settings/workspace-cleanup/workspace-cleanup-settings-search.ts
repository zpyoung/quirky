import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { WORKSPACE_ARCHIVE_SUPPORTED } from '../../../../../shared/workspace-cleanup-policy'
import type { SettingsSearchEntry } from '../settings-search'
import { translateSearchKeyword } from '../settings-search-keywords'
import { catalogEntry } from '../settings-search-catalog'

function cleanupKeywords(): string[] {
  return [
    ...translateSearchKeyword('components.settings.workspaceCleanup.search.cleanup', 'cleanup'),
    ...translateSearchKeyword('components.settings.workspaceCleanup.search.cleanUp', 'clean up'),
    ...translateSearchKeyword('components.settings.workspaceCleanup.search.delete', 'delete')
  ]
}

/** One entry per searchable row; each row's SearchableSetting uses the same title. */
export const getWorkspaceCleanupSettingsSearchParts = createLocalizedCatalog(
  () =>
    ({
      review: catalogEntry('components.settings.workspaceCleanup.manual.', {
        title: ['review', 'Review workspaces'],
        description: ['description', 'See every workspace and choose which to delete.'],
        keywords: {
          'components.settings.workspaceCleanup.search.manual': 'manual'
        },
        extraKeywords: cleanupKeywords()
      }),
      status: catalogEntry('components.settings.workspaceCleanup.search.', {
        title: ['components.settings.workspaceCleanup.automatic.title', 'Automatic cleanup'],
        description: [
          'automaticDescription',
          'Whether automatic cleanup is on, when it runs next, and running the rules now.'
        ],
        keywords: {
          runRulesNow: 'run rules now',
          cleanUpNow: 'clean up now',
          automatic: 'automatic',
          schedule: 'schedule'
        }
      }),
      merged: catalogEntry('components.settings.workspaceCleanup.rules.', {
        title: ['merged', 'Delete merged workspaces'],
        description: [
          'mergedDescription',
          'The pull request is merged and everything in the workspace is in it.'
        ],
        keywords: {
          'components.settings.workspaceCleanup.search.pullRequest': 'PR'
        },
        extraKeywords: cleanupKeywords()
      }),
      unchanged: {
        title: translate(
          'components.settings.workspaceCleanup.rules.unchanged',
          'Delete unchanged workspaces'
        ),
        description: translate(
          'components.settings.workspaceCleanup.rules.unchangedDescription',
          'No commits beyond the default branch and no edits.'
        ),
        keywords: cleanupKeywords()
      },
      inactive: catalogEntry('components.settings.workspaceCleanup.search.', {
        title: WORKSPACE_ARCHIVE_SUPPORTED
          ? translate(
              'components.settings.workspaceCleanup.rules.inactiveCleanUp',
              'Clean up inactive workspaces'
            )
          : translate(
              'components.settings.workspaceCleanup.rules.inactive',
              'Delete inactive workspaces'
            ),
        description: ['inactiveDescription', 'No activity for a number of days.'],
        keywords: {
          stale: 'stale',
          days: 'days'
        },
        extraKeywords: cleanupKeywords()
      }),
      automationRuns: catalogEntry('components.settings.workspaceCleanup.rules.', {
        title: ['automationRuns', 'Delete finished automation workspaces'],
        description: [
          'automationRunsDescription',
          'Workspaces an automation run created, once the run has finished.'
        ],
        keywords: {
          'components.settings.workspaceCleanup.search.automations': 'automations'
        }
      }),
      orchestrationWorkers: catalogEntry('components.settings.workspaceCleanup.rules.', {
        title: ['orchestrationWorkers', 'Delete released orchestration worker workspaces'],
        description: [
          'orchestrationWorkersDescription',
          'Workspaces an orchestration worker used, once the coordinator has released it.'
        ],
        keywords: {
          'components.settings.workspaceCleanup.search.orchestration': 'orchestration'
        }
      }),
      keepIgnoredFiles: catalogEntry('components.settings.workspaceCleanup.protection.', {
        title: ['keepIgnoredFiles', 'Keep workspaces with ignored files'],
        description: [
          'keepIgnoredFilesDescription',
          "Files like .env and local config can't be recovered. node_modules and build output don't count."
        ],
        keywords: {
          'components.settings.workspaceCleanup.search.protection': 'protection'
        },
        extraKeywords: ['.env']
      }),
      deleteChatHistory: catalogEntry('components.settings.workspaceCleanup.search.', {
        title: [
          'components.settings.workspaceCleanup.chatHistory.deleteWithWorkspace',
          'Trash Claude Code transcripts from deleted workspaces'
        ],
        description: [
          'components.settings.workspaceCleanup.chatHistory.deleteWithWorkspaceDescription',
          'Claude Code transcripts from deleted workspaces are moved to Trash automatically to free disk space.'
        ],
        keywords: {
          chat: 'chat',
          transcripts: 'transcripts',
          diskSpace: 'disk space'
        }
      }),
      activity: catalogEntry('components.settings.workspaceCleanup.search.', {
        title: ['components.settings.workspaceCleanup.activity.title', 'Activity'],
        description: ['activityDescription', 'What each cleanup run removed and kept.'],
        keywords: {
          history: 'history',
          runs: 'runs'
        }
      })
    }) satisfies Record<string, SettingsSearchEntry>
)

export function getWorkspaceCleanupSettingsSearchEntries(): SettingsSearchEntry[] {
  return Object.values(getWorkspaceCleanupSettingsSearchParts())
}
