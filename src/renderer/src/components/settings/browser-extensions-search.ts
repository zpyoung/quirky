import { translate } from '@/i18n/i18n'
import type { SettingsSearchEntry } from './settings-search'

export function getBrowserExtensionsSearchEntry() {
  return {
    targetSectionId: 'browser-extensions',
    title: translate('settings.browser.extensions.title', 'Extensions'),
    description: translate(
      'settings.browser.extensions.description',
      'Install Chrome Web Store extensions in a browser profile on this computer.'
    ),
    keywords: [
      translate('auto.components.settings.browser.extensions.search.8e8423e77f', 'chrome'),
      translate('auto.components.settings.browser.extensions.search.573d429583', 'web store'),
      translate('auto.components.settings.browser.extensions.search.ca2f6b7579', 'extension'),
      translate('auto.components.settings.browser.extensions.search.e71aea242d', 'add-on')
    ]
  } satisfies SettingsSearchEntry
}
