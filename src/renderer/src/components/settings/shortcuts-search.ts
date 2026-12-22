import type { SettingsSearchEntry } from './settings-search'
import { translate } from '@/i18n/i18n'
import { catalogEntry } from './settings-search-catalog'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getLocalizedShortcutDefinitions } from './shortcut-groups'

export const getTerminalShortcutPolicySearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry =>
    catalogEntry('auto.components.settings.shortcuts.search.', {
      title: ['f052906167', 'Shortcuts in Terminal'],
      description: [
        'ebd7d81e1d',
        'Choose whether Quirky or the focused terminal wins when shortcuts overlap.'
      ],
      keywords: {
        ca6a0c2df7: 'shortcut',
        '0ecba9aa5f': 'keyboard',
        '7e3fc707aa': 'terminal',
        '7f1b38f59a': 'tui',
        f1adebbe8c: 'shell',
        '0f8cb15582': 'agent',
        '0ecfc47434': 'conflict',
        afda131738: 'quirky first',
        '4811a8264a': 'terminal first'
      }
    })
)

const getShortcutDefinitionSearchEntries = createLocalizedCatalog(() =>
  getLocalizedShortcutDefinitions().map((item) => ({
    actionId: item.id,
    searchEntry: {
      title: item.title,
      description: translate(
        'auto.components.settings.shortcuts.search.groupShortcut',
        '{{value0}} shortcut',
        { value0: item.group }
      ),
      keywords: [...item.searchKeywords]
    }
  }))
)

export function getShortcutsPaneSearchEntries(options?: {
  includeManagedBrowser?: boolean
  includeMobileEmulator?: boolean
}): SettingsSearchEntry[] {
  const includeManagedBrowser = options?.includeManagedBrowser !== false
  const includeMobileEmulator = options?.includeMobileEmulator !== false
  return [
    ...getShortcutDefinitionSearchEntries()
      .filter(
        ({ actionId }) =>
          (includeManagedBrowser ||
            (actionId !== 'tab.newBrowser' && actionId !== 'tab.newBrowserSplitRight')) &&
          (includeMobileEmulator || actionId !== 'tab.newSimulator')
      )
      .map(({ searchEntry }) => searchEntry),
    getTerminalShortcutPolicySearchEntry()
  ]
}
