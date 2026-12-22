import { catalog } from './settings-search-catalog'

export const getMobileEmulatorSearchEntries = catalog(
  'auto.components.settings.mobile.emulator.search.',
  [
    {
      title: ['cdd3c31918', 'Mobile Emulator'],
      description: [
        '9595354cff',
        'Configure mobile emulator support for Quirky and coding agents.'
      ],
      keywords: {
        '25159de808': 'mobile emulator',
        c5eca29310: 'ios simulator',
        '2d67f708ce': 'simulator',
        '6b6407dc1f': 'emulator',
        '49727355a3': 'iphone',
        bec7231663: 'ipad',
        '7c5a8a2bee': 'xcode',
        '84e5706975': 'serve-sim',
        d4b7833894: 'quirky cli',
        '9353854ff3': 'quirky emulator',
        ac0a985873: 'emulator skill',
        '1ad6fb6230': 'default device',
        b8ddd13195: 'agent emulator'
      }
    },
    {
      title: ['54184cb9c5', 'Default Emulator Device'],
      description: ['2348045036', 'Choose which emulator device Quirky opens by default.'],
      keywords: {
        ab4814f3c5: 'default simulator',
        '1dc8c52ffa': 'default iphone',
        ec3c4043fd: 'default ipad',
        '25d7bfbcd4': 'udid',
        '04c5f5d901': 'device'
      }
    },
    {
      title: ['0b95dfd5b3', 'Emulator Availability'],
      description: [
        'ea1f51b980',
        'Check whether Xcode, simctl, serve-sim, and emulator devices are ready.'
      ],
      keywords: {
        '42bfab45d8': 'availability',
        '3211e7acf9': 'xcrun',
        '7650063d17': 'simctl',
        '27397fe8e9': 'xcode command line tools',
        '8ef0f08d36': 'runtime'
      }
    },
    {
      title: ['ea3eac39bb', 'Agent CLI Control'],
      description: [
        '2e0b45b2ba',
        'Use Quirky CLI commands to list, attach, tap, and type into a mobile emulator.'
      ],
      keywords: {
        f8b871d655: 'agent cli',
        '6f728f1456': 'emulator tap',
        '64494f03c3': 'emulator attach',
        bbe4267416: 'emulator type',
        '2bb2e09225': 'mobile skill'
      }
    }
  ]
)
