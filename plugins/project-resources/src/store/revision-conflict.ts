import type { Association } from '../association'
import type { Collection, Membership } from '../collection'
import type { HomeNote, PinOrder } from '../project-home'
import type { ResourceEntry } from '../resource-entry'

export type Revised = ResourceEntry | Collection | Membership | Association | HomeNote | PinOrder

export class RevisionConflict extends Error {
  readonly current: Revised

  constructor(current: Revised) {
    super('This changed since it was read.')
    this.name = 'RevisionConflict'
    this.current = current
  }
}

export function checkRevision<T extends Revised>(current: T, expected: number): T {
  if (current.revision !== expected) {
    throw new RevisionConflict(current)
  }
  return current
}
