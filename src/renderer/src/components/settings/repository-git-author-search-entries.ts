import type { Repo } from '../../../../shared/repo-types'
import type { SettingsSearchEntry } from './settings-search'
import { catalogEntry } from './settings-search-catalog'

export function getRepositoryGitAuthorSearchEntries(repo: Repo): SettingsSearchEntry[] {
  return [
    catalogEntry('auto.components.settings.repository.search.', {
      title: ['eec3995dc6', 'Git AI Author'],
      description: ['6cc5c65e64', 'Project-specific git generation overrides.'],
      keywords: {
        a47f51127e: 'source control',
        cfad7ce5f3: 'ai',
        eec39b3de6: 'commit message',
        '5ff7fe1ade': 'pull request',
        '8068d8d0f1': 'pr',
        '917dce844a': 'branch name',
        '130d76dc16': 'rename',
        fa3131f223: 'model',
        fff8834983: 'prompt'
      },
      extraKeywords: [repo.displayName]
    }),
    catalogEntry('auto.components.settings.repository.search.', {
      title: ['31bd0a2420', 'MCP Configs'],
      description: ['3c31801626', 'Inspect project-level MCP server config files.'],
      keywords: {
        '343f0a508c': 'mcp',
        '16dc7a4637': 'model context protocol',
        e760e3fae7: '.mcp.json',
        '26f42fe773': '.cursor/mcp.json',
        db11b337c4: '.claude.json',
        d73fb47b45: '.claude/mcp.json'
      },
      extraKeywords: [repo.displayName]
    })
  ]
}
