import type { PluginChatViewListEntry } from '../../../shared/plugins/plugin-chat-view'

// Kept on this desktop so a view whose plugin was removed can still be named.
const STORAGE_KEY = 'quirky.chat.pluginViewNames.v1'
const MAX_NAMES = 200

function stored(): Map<string, string> {
  const names = new Map<string, string>()
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    for (const entry of Array.isArray(parsed) ? parsed : []) {
      if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string') {
        names.set(entry[0], entry[1])
      }
    }
  } catch {
    // unreadable storage reads as no names
  }
  return names
}

/** Remembers which plugin each listed view belongs to, dropping the oldest past the cap. */
export function rememberPluginChatViewNames(views: readonly PluginChatViewListEntry[]): void {
  const names = stored()
  for (const view of views) {
    names.delete(view.viewKey)
    names.set(view.viewKey, view.pluginName)
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...names].slice(-MAX_NAMES)))
  } catch {
    // a removed view then goes unnamed
  }
}

/** The plugin a view key belongs to, or null when nothing still knows it. */
export function pluginChatViewOwnerName(
  viewKey: string,
  views: readonly PluginChatViewListEntry[]
): string | null {
  const grant = viewKey.slice(0, viewKey.lastIndexOf('/') + 1)
  const sibling = views.find((view) => view.viewKey.startsWith(grant))
  return sibling?.pluginName ?? stored().get(viewKey) ?? null
}
