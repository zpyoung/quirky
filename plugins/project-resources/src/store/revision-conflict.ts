import type { Collection, Membership } from '../collection'
import type { ResourceEntry } from '../resource-entry'

export class RevisionConflict extends Error {
  readonly current: ResourceEntry | Collection | Membership

  constructor(current: ResourceEntry | Collection | Membership) {
    super('This changed since it was read.')
    this.name = 'RevisionConflict'
    this.current = current
  }
}

export function checkRevision<T extends ResourceEntry | Collection | Membership>(
  current: T,
  expected: number
): T {
  if (current.revision !== expected) {
    throw new RevisionConflict(current)
  }
  return current
}
