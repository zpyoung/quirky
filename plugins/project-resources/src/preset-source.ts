import { liveBindingOf } from './live-binding'
import type { ResourceSource } from './resource-entry'

/** A path without an item was saved unchecked, so only opening it can tell. */
export function opensFromPreset(source: ResourceSource): boolean {
  switch (source.kind) {
    case 'link':
    case 'tracker':
    case 'live':
      return true
    case 'project-path':
    case 'workspace-path':
      return source.item !== 'folder'
    case 'record':
      return liveBindingOf(source)?.kind === 'view'
    default:
      return false
  }
}
