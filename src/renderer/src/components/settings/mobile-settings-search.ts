import type { SettingsSearchEntry } from './settings-search'
import { getMobilePaneSearchEntries } from './mobile-pane-search'
import { catalogEntry } from './settings-search-catalog'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getMobileOverviewSearchEntry = createLocalizedCatalog((): SettingsSearchEntry =>
  catalogEntry('auto.components.settings.mobile.settings.search.', {
    title: ['ffd52a96e4', 'Mobile'],
    description: ['671eb4173c', 'Control terminals and agents from your phone.'],
    keywords: {
      f213400800: 'mobile',
      f4ed142753: 'phone',
      '5d5af8e041': 'iphone',
      cf2c93b479: 'pair',
      '87816d1c59': 'qr',
      '59b1d75fd1': 'code',
      '0b7e585cb9': 'scan',
      '7e801801ac': 'remote',
      a7eececc1d: 'android',
      '6bfa001752': 'apk',
      '8d4ba0ef09': 'beta',
      b730ff7049: 'app'
    }
  })
)

export const getMobileSidebarShortcutSearchEntry = createLocalizedCatalog((): SettingsSearchEntry =>
  catalogEntry('auto.components.settings.mobile.settings.search.', {
    title: ['1de96ec8a6', 'Show Quirky Mobile Button'],
    description: ['682293cadf', 'Show the Quirky Mobile button at the top of the left sidebar.'],
    keywords: {
      '74618577c7': 'mobile',
      '5e5b8878bf': 'phone',
      '5bff6a2ef0': 'sidebar',
      '6cf5f54ce1': 'button',
      '648eeada79': 'hide',
      ac79fe4a04: 'show'
    }
  })
)

export const getMobileSettingsPaneSearchEntries = createLocalizedCatalog(
  (): SettingsSearchEntry[] => [
    getMobileOverviewSearchEntry(),
    getMobileSidebarShortcutSearchEntry(),
    ...getMobilePaneSearchEntries()
  ]
)
