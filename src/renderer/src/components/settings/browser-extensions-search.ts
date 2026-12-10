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
    keywords: ['chrome', 'web store', 'extension', 'add-on']
  } satisfies SettingsSearchEntry
}
