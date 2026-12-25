import type { PluginSearchItem } from '../../../../shared/plugins/plugin-search'
import type { PluginHostListEntry } from '../../../../preload/api-types'

export const LINKS_ROUTE = 'quirky://links/one'

export const linksPlugin: PluginHostListEntry = {
  pluginKey: 'acme.links',
  consentFingerprint: 'reviewed',
  name: 'Links',
  version: '1.0.0',
  publisher: 'acme',
  status: 'idle',
  needsReconsent: false,
  isDev: false,
  official: false,
  bundled: false,
  generation: 'first',
  projectScopes: ['project:repo:repo-1'],
  capabilities: [],
  panels: [
    { id: 'main', title: 'Saved links', tabKey: 'plugin:acme.links/main', location: 'main' }
  ],
  commands: [],
  slots: [
    {
      id: 'links',
      location: 'workspace',
      icon: 'list',
      when: 'workspace',
      title: 'Links',
      command: 'links.open',
      panel: 'main',
      search: { command: 'links.search' }
    }
  ],
  hasWorker: true,
  restarts: 0
}

export const linkFound = (
  title: string,
  more: Partial<PluginSearchItem> = {}
): PluginSearchItem => ({
  route: LINKS_ROUTE,
  projectKey: 'project:repo:repo-1',
  project: 'App',
  title,
  matches: [],
  uses: [],
  useCount: 0,
  ...more
})

export const linksReply = (items: PluginSearchItem[], total = items.length) => ({
  ok: true,
  value: { items, total, nextCursor: null }
})
