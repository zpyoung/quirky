import type { SettingsSearchEntry } from './settings-search'
import { catalogEntry } from './settings-search-catalog'

export function getNewWorktreeCardStyleSearchEntry(): SettingsSearchEntry {
  return catalogEntry('auto.components.settings.experimental.search.newWorktreeCardStyle.', {
    title: ['title', 'New card style'],
    description: [
      'description',
      'Preview updated worktree-card layout, metadata placement, card-display menu options, and status presentation.'
    ],
    keywords: {
      'auto.components.settings.experimental.search.0d24759f14': 'experimental',
      card: 'card',
      cards: 'cards',
      worktree: 'worktree',
      worktrees: 'worktrees',
      metadata: 'metadata',
      status: 'status',
      menu: 'menu'
    }
  })
}
