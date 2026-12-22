import { translateSearchKeyword } from './settings-search-keywords'
import { catalog } from './settings-search-catalog'
import { getMachineNameSearchEntries } from './machine-name-search'

const getNetworkInterfaceSearchEntries = catalog('auto.components.settings.mobile.pane.search.', [
  {
    title: ['d96c315227', 'Network Interface'],
    description: ['3190ef67a4', 'Choose which network address to use for mobile pairing.'],
    keywords: {
      '7b37c2e557': 'network',
      a023683767: 'interface',
      c690e3ee38: 'tailscale',
      '16bff559a0': 'tailnet',
      '87711f4b8f': 'vpn',
      d0c89bc4a9: 'overlay',
      '1f70d63998': 'ip',
      dd6e671aa9: 'address',
      '1802188b5d': 'wifi',
      '70f505f3c3': 'lan',
      '126afc5dbd': 'remote'
    }
  }
])

export const getMobilePaneSearchEntries = catalog('auto.components.settings.mobile.pane.search.', [
  {
    title: ['d49925710a', 'Mobile Pairing'],
    description: ['7fb728fb2b', 'Pair a mobile device by scanning a QR code.'],
    keywords: {
      '6db86f445f': 'mobile',
      '3c1807a81a': 'qr',
      '4a0c826f3d': 'code',
      e518cbd61c: 'pair',
      ad08035c5f: 'phone',
      '2128a21096': 'scan'
    }
  },
  {
    title: ['9d3a9397ba', 'Connected Devices'],
    description: ['13419718b3', 'Manage paired mobile devices.'],
    keywords: {
      '6db86f445f': 'mobile',
      '82783d9b71': 'devices',
      '905c65a308': 'revoke',
      '5e8fda4d7f': 'paired',
      '7d01f93ec0': 'connected'
    }
  },
  getNetworkInterfaceSearchEntries,
  {
    title: ['1e711aca11', 'When you leave the mobile app'],
    description: [
      '707fc78052',
      'Choose what happens to terminals you were viewing on mobile after you close the app or switch away.'
    ],
    keywords: {
      '6db86f445f': 'mobile',
      b34ad5b3a7: 'terminal',
      '6cd2bfdb0e': 'restore',
      ad08035c5f: 'phone',
      fadcbfdd99: 'fit',
      '356c31d6dc': 'width',
      aa3f736042: 'resize',
      '8015fd9523': 'hold',
      '3a5e31e84b': 'leave',
      '9e16be01d6': 'background',
      dbccde3a60: 'close'
    }
  },
  // Why: the machine name is one setting shown on several panes; the Mobile pane only adds its
  // own keyword so "mobile machine name" still lands here.
  () =>
    getMachineNameSearchEntries().map((entry) => ({
      ...entry,
      keywords: [
        ...translateSearchKeyword(
          'auto.components.settings.mobile.pane.search.6db86f445f',
          'mobile'
        ),
        ...(entry.keywords ?? [])
      ]
    }))
])
