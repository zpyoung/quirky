import { MERCURY_CHANGES_CAPABILITY } from '../../shared/mercury-changes'

let available = false

/** Set by the tool host once the bots runtime and the floor holds it needs are bound. */
export function noteMercuryProposalsAvailable(value: boolean): void {
  available = value
}

/** `mercury-changes.v1` where this host keeps proposals; an older client ignores it. */
export function mercuryChangesCapabilities(): (typeof MERCURY_CHANGES_CAPABILITY)[] {
  return available ? [MERCURY_CHANGES_CAPABILITY] : []
}
