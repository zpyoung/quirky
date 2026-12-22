import { translate } from '@/i18n/i18n'
import { catalog, catalogEntry } from './settings-search-catalog'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from './settings-search'

export function getDeveloperSectionLabels(): { title: string; description: string } {
  if (globalThis.window?.api?.localModules?.command) {
    return {
      title: translate(
        'auto.components.settings.DeveloperPermissionsPane.developerTitle',
        'Developer'
      ),
      description: translate(
        'auto.components.settings.DeveloperPermissionsPane.developerDescription',
        'Manage local source modules and macOS permissions for developer tools.'
      )
    }
  }

  return {
    title: translate('auto.components.settings.Settings.65660d4548', 'macOS Permissions'),
    description: translate(
      'auto.components.settings.Settings.9b83cc62c2',
      'macOS privacy access for terminal-launched developer tools.'
    )
  }
}

export const getLocalModulesSearchEntry = createLocalizedCatalog(() =>
  catalogEntry('auto.components.settings.LocalModulesPane.', {
    title: ['title', 'Local modules'],
    description: [
      'description',
      'Use selected source files from local checkouts or folders. Code stays on this Mac.'
    ],
    targetSectionId: 'local-modules',
    keywords: {
      searchHotReload: ['hot reload', 'hot module replacement', 'hmr', 'quirky dev'],
      searchWorktree: 'worktree',
      searchSourceRoot: 'source root',
      searchLocalDevelopment: 'local development',
      searchRollBack: ['roll back', 'rollback']
    }
  })
)

export function getDeveloperPermissionsPaneSearchEntries(
  showMacPermissions = true
): SettingsSearchEntry[] {
  const permissions = showMacPermissions ? getMacPermissionsSearchEntries() : []
  if (globalThis.window?.api?.localModules?.command) {
    return [...permissions, getLocalModulesSearchEntry()]
  }
  return permissions
}

const getMacPermissionsSearchEntries = catalog(
  'auto.components.settings.developer.permissions.search.',
  [
    {
      title: ['e92cb0896d', 'Developer Permissions'],
      description: ['bc8ac95310', 'macOS permissions for terminal-launched developer tools.'],
      keywords: {
        a98aa11a9c: 'permissions',
        '2270ccff3f': 'privacy',
        '0c13b249e3': 'tcc',
        '6db4fca386': 'macos',
        '4e225e7c56': 'developer tools'
      }
    },
    {
      title: ['302c0c42f9', 'Microphone and Camera'],
      description: ['6eca1636b7', 'Allow voice, transcription, webcam, and media capture tools.'],
      keywords: {
        ed7c12bdb4: 'microphone',
        '259b829b84': 'camera',
        af122938a3: 'voice',
        b192432ef0: 'audio',
        a765112513: 'video',
        f061f08b7b: 'sox',
        '1e6e27b202': 'ffmpeg',
        '00e954319e': 'whisper'
      }
    },
    {
      title: ['39bb49e662', 'Screen Recording and Accessibility'],
      description: [
        '2e5d98ab56',
        'Allow screenshots, screen inspection, keystrokes, and window automation.'
      ],
      keywords: {
        '3cd51d18a1': 'screen recording',
        '08f8039ca9': 'accessibility',
        '0a467b750e': 'screenshot',
        '5610022e1e': 'automation',
        '7f145a3984': 'window'
      }
    },
    {
      title: ['bbf543a3a1', 'Full Disk Access'],
      description: [
        '05ab708ee5',
        'Open the macOS privacy pane for protected project and worktree file access.'
      ],
      keywords: {
        c10e36cbd1: 'full disk access',
        '4438f81bfa': 'documents',
        a0c19119fb: 'downloads',
        ce07159ff5: 'desktop',
        '3e0131e45d': 'icloud'
      }
    },
    {
      title: ['3363889768', 'LAN, USB, and Bluetooth'],
      description: ['acad3d4743', 'Allow device tools and LAN access used from terminal sessions.'],
      keywords: {
        // Why: UI says LAN (aligned with mobile), but macOS System Settings still
        // labels the privacy toggle "Local Network" — index both through the
        // catalogs so every locale keeps the wording macOS actually shows it.
        '87620e6416': 'lan',
        fa3239cd42: ['local network', 'local-network'],
        c4a4a02ea4: 'usb',
        e3fbc48083: 'bluetooth',
        '78a10b826f': 'bonjour',
        '11653d3f42': 'mdns',
        '6c82846f66': 'device'
      }
    }
  ]
)
