import { catalog } from './settings-search-catalog'

export const getSshPaneSearchEntries = catalog('auto.components.settings.ssh.search.', [
  {
    title: ['380a788da7', 'SSH Connections'],
    description: ['74c6d90d78', 'Manage SSH hosts.'],
    keywords: {
      '7efd17e816': 'ssh',
      d4bcd497c7: 'remote',
      f9493b80c0: 'server',
      '237b391f7c': 'connection',
      '8fb1cc87cc': 'host'
    }
  },
  {
    title: ['f5a691bb6c', 'Add SSH Target'],
    description: ['62826efbe9', 'Add a new SSH host.'],
    keywords: {
      '7efd17e816': 'ssh',
      f7b6383aec: 'add',
      '00d1fda01a': 'new',
      '09395490af': 'target',
      '8fb1cc87cc': 'host',
      f9493b80c0: 'server'
    }
  },
  {
    title: ['41a3127094', 'Import from SSH Config'],
    description: ['7f251a45a8', 'Import hosts from ~/.ssh/config.'],
    keywords: {
      '7efd17e816': 'ssh',
      '3b12e064a4': 'import',
      '5220501141': 'config',
      '2cd40ba0d0': 'hosts'
    }
  },
  {
    title: ['a3058f3605', 'Test Connection'],
    description: ['96ca5d9a0b', 'Test connectivity to an SSH target.'],
    keywords: {
      '7efd17e816': 'ssh',
      '8cb870b109': 'test',
      '237b391f7c': 'connection',
      d41f296f64: 'ping'
    }
  }
])
