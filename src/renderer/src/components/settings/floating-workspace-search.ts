import { translateSearchKeyword } from './settings-search-keywords'
import { catalogEntry } from './settings-search-catalog'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

function buildFloatingWorkspaceSearchEntries(includeBrowser: boolean) {
  return [
    catalogEntry('auto.components.settings.floating.workspace.search.', {
      title: ['avatarWorkspaceTitle', 'Avatar Workspace'],
      description: [
        'avatarWorkspaceDescription',
        'Enable workspace tools independently of Avatar, choose where new tabs start, and choose the workspace launcher location.'
      ],
      keywords: {
        avatarWorkspace: 'avatar workspace',
        a08e482f6d: 'floating workspace',
        '6f183fa1b9': 'floating terminal',
        ebeedb2f6a: 'quick terminal',
        '2b5efa55c9': 'global',
        '6410fe83d8': 'terminal',
        '884e5e6132': 'markdown',
        '156ffeee08': 'note',
        '52db6e3baf': 'notes',
        a38bfc3f77: 'quick panel',
        '6765b85e48': 'launch directory',
        a452146574: 'toggle button',
        '94f4d013c8': 'status bar'
      },
      extraKeywords: [
        ...(includeBrowser
          ? translateSearchKeyword(
              'auto.components.settings.floating.workspace.search.49db74a92d',
              'browser'
            )
          : [])
      ]
    })
  ]
}

const getFloatingWorkspaceSearchEntriesWithBrowser = createLocalizedCatalog(() =>
  buildFloatingWorkspaceSearchEntries(true)
)
const getFloatingWorkspaceSearchEntriesWithoutBrowser = createLocalizedCatalog(() =>
  buildFloatingWorkspaceSearchEntries(false)
)

export function getFloatingWorkspaceSearchEntries(options?: { includeBrowser?: boolean }) {
  return options?.includeBrowser === false
    ? getFloatingWorkspaceSearchEntriesWithoutBrowser()
    : getFloatingWorkspaceSearchEntriesWithBrowser()
}
