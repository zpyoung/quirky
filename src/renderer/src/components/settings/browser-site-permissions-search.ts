import type { SettingsSearchEntry } from './settings-search'
import { catalogEntry } from './settings-search-catalog'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getBrowserSitePermissionsSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry =>
    catalogEntry('settings.browser.sitePermissions.search.', {
      title: ['settings.browser.sitePermissions.title', 'Site permissions'],
      description: [
        'settings.browser.sitePermissions.description',
        'Sites ask before using your camera, microphone, location, opening other apps and more. Change what you allowed or blocked for each site.'
      ],
      keywords: {
        'auto.components.settings.browser.search.2d2d995c58': 'browser',
        permissions: 'permissions',
        camera: 'camera',
        microphone: 'microphone',
        location: 'location',
        notifications: 'notifications',
        clipboard: 'clipboard',
        localNetwork: 'local network',
        apps: 'apps'
      }
    })
)
