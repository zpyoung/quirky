import type { SettingsSearchEntry } from './settings-search'
import { catalogEntry } from './settings-search-catalog'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getMachineNameSearchKeywords } from './machine-name-search'

export const getRuntimeEnvironmentsSearchEntry = createLocalizedCatalog((): SettingsSearchEntry =>
  catalogEntry('auto.components.settings.runtime.environments.search.', {
    title: ['3517fb2ec0', 'Remote Quirky Servers'],
    description: [
      'addShareDefault',
      'Add a remote Quirky server, share this computer, or choose where new projects open.'
    ],
    keywords: {
      d198440ce3: 'runtime',
      ebd5369acf: 'environment',
      '09568ccc65': 'server',
      d760866285: 'client',
      '5cd7dca3b8': 'remote',
      '104f4d7dbd': 'pairing',
      '81444c4102': 'pairing url',
      f1575f1e09: 'web client',
      '45501ff2c3': 'cloud',
      '772e3b4753': 'vm',
      c6e5a03aa0: 'dev box',
      defaultHostKeyword: 'default host',
      newProjectsKeyword: 'new projects',
      // Why: the setting's former name, so existing users can still find it.
      activeServerKeyword: 'active server',
      'auto.components.settings.managedServers.search.title': 'Quirky on your SSH hosts',
      'auto.components.settings.managedServers.search.keywordSsh': 'ssh',
      shareComputerKeyword: 'share this computer',
      accessLinkKeyword: 'access link',
      installKeyword: 'install server',
      // Why: the section's former name, so users who knew it can still find it.
      'auto.components.settings.managedServers.search.keywordFormerName': 'managed servers'
    },
    extraKeywords: [
      // Why: Share this computer mounts the machine name field, so its keywords open this pane.
      ...getMachineNameSearchKeywords()
    ]
  })
)

export const getWebRuntimeEnvironmentsSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry =>
    catalogEntry('auto.components.settings.runtime.environments.search.', {
      title: ['3517fb2ec0', 'Remote Quirky Servers'],
      description: ['baec27aa8f', 'Connect this browser to a saved Quirky server.'],
      keywords: {
        d198440ce3: 'runtime',
        ebd5369acf: 'environment',
        '09568ccc65': 'server',
        d760866285: 'client',
        '5cd7dca3b8': 'remote',
        '2bd988d041': 'pairing code',
        '45501ff2c3': 'cloud',
        '772e3b4753': 'vm'
      }
    })
)
