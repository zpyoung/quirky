import { catalog } from './settings-search-catalog'

export const getNotificationsPaneSearchEntries = catalog(
  'auto.components.settings.notifications.search.',
  [
    {
      title: ['4a210b2f72', 'Enable Notifications'],
      description: ['0534c76311', 'Master switch for Quirky desktop notifications.'],
      keywords: {
        ca8faa40d7: 'notifications',
        '51ae2183e1': 'desktop',
        '72539aede4': 'system',
        adbc3a0fcf: 'native'
      }
    },
    {
      title: ['machines', 'Machines'],
      description: [
        'machinesDescription',
        'Choose which machines can show notifications on this computer, such as SSH machines or paired servers.'
      ],
      keywords: {
        ca8faa40d7: 'notifications',
        host: 'host',
        remote: 'remote',
        ssh: 'ssh',
        mute: 'mute'
      }
    },
    {
      title: ['96562a72c6', 'Suppress While Focused'],
      description: ['7247b97a31', 'Avoid notifying when Quirky is focused on the active worktree.'],
      keywords: {
        ca8faa40d7: 'notifications',
        a4c3b29a3c: 'focused',
        fa60d8e4ab: 'suppress',
        '4ada6bfde9': 'filtering'
      }
    },
    {
      title: ['ea8cb8d9ce', 'Notification Sound'],
      description: [
        'c718793e95',
        'Choose the built-in, system, or local audio file Quirky plays for desktop notifications.'
      ],
      keywords: {
        ca8faa40d7: 'notifications',
        dc7d7c07cd: 'sound',
        '6e08f78315': 'audio',
        '5362074f19': 'mp3',
        '57e34a31cd': 'wav',
        d16ae23645: 'ogg',
        '6ecb8418cb': 'm4a',
        '722face52f': 'aac',
        '079c29aeb5': 'flac',
        '3014ad1b8f': 'ding',
        ef86a782cc: 'bong'
      }
    },
    {
      title: ['aace1a62c6', 'Notification Volume'],
      description: ['eeb6f77322', 'Playback volume for non-system notification sounds.'],
      keywords: {
        ca8faa40d7: 'notifications',
        dc7d7c07cd: 'sound',
        d58b64dddf: 'volume',
        ecdeff4993: 'loudness'
      }
    },
    {
      title: ['ef9b311346', 'Send Test Notification'],
      description: [
        '4e30b1925e',
        'Trigger a sample desktop notification using the native delivery path.'
      ],
      keywords: {
        ca8faa40d7: 'notifications',
        aa288005c3: 'test'
      }
    }
  ]
)
