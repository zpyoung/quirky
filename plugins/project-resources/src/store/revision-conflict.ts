import type { AgentSuggestion } from '../agent-suggestion'
import type { Association } from '../association'
import type { Collection, Membership } from '../collection'
import type { HomeNote, PinOrder } from '../project-home'
import type { ResourceEntry } from '../resource-entry'
import type { Preset } from '../workspace-preset'

export type Revised =
  | AgentSuggestion
  | ResourceEntry
  | Collection
  | Membership
  | Association
  | HomeNote
  | PinOrder
  | Preset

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
