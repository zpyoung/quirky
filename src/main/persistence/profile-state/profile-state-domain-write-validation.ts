import { PROFILE_STATE_DOCUMENT_VERSION } from './profile-state-database-schema'
import {
  splitProfileStateDocument,
  type ProfileStateDocumentPart
} from './profile-state-document-parts'
import { hashProfileStateJson } from './profile-state-documents'
import type { AutomationRunsWritePreparation } from './profile-state-automation-runs'
import { isProfileStateSessionDelta } from './profile-state-session-delta'
import type {
  ProfileStateDomainMutation,
  ProfileStateDomainTransaction
} from './profile-state-domain-writes'

export type PreparedProfileStateMutation = ProfileStateDomainMutation & {
  domainVersion: number
  payloadHash: string | null
  // Keep the checked history value only for this write so normalization does not parse it again.
  automationRunsValue?: unknown
  automationRuns?: AutomationRunsWritePreparation
  parts?: readonly ProfileStateDocumentPart[]
}

export function validateProfileStateDomainTransaction(
  transaction: ProfileStateDomainTransaction
): void {
  if (!Number.isSafeInteger(transaction.expectedRevision) || transaction.expectedRevision < 0) {
    throw new Error('Profile state expected revision is invalid')
  }
  if (
    !Array.isArray(transaction.replacements) ||
    (transaction.replacements.length === 0 &&
      !transaction.sessionDeltas?.length &&
      transaction.automationRunsAfter === undefined)
  ) {
    throw new Error('Profile state domain transaction requires at least one replacement')
  }
  const domains = new Set<string>()
  for (const replacement of transaction.replacements) {
    validateProfileStateDomainMutation(replacement)
    if (domains.has(replacement.domain)) {
      throw new Error(`Profile state domain transaction repeats domain: ${replacement.domain}`)
    }
    domains.add(replacement.domain)
  }
  for (const delta of transaction.sessionDeltas ?? []) {
    if (!isProfileStateSessionDelta(delta) || transaction.complete || domains.has(delta.domain)) {
      throw new Error('Invalid or repeated profile state session delta')
    }
    domains.add(delta.domain)
  }
  if (transaction.automationRunsAfter !== undefined && domains.has('automationRuns')) {
    throw new Error('Profile state automationRuns delta repeats domain: automationRuns')
  }
}

export function prepareProfileStateDomainMutation(
  replacement: ProfileStateDomainMutation
): PreparedProfileStateMutation {
  const payloadHash =
    replacement.payload === null ? null : hashProfileStateJson(replacement.payload)
  let parsed: unknown
  if (replacement.payload !== null) {
    try {
      parsed = JSON.parse(replacement.payload)
    } catch {
      throw new Error(`Profile state domain payload is invalid JSON: ${replacement.domain}`)
    }
  }
  return {
    domain: replacement.domain,
    payload: replacement.payload,
    now: replacement.now,
    domainVersion: replacement.domainVersion ?? PROFILE_STATE_DOCUMENT_VERSION,
    payloadHash,
    automationRunsValue: replacement.domain === 'automationRuns' ? parsed : undefined,
    parts:
      replacement.payload === null
        ? undefined
        : splitProfileStateDocument(replacement.domain, replacement.payload, parsed)
  }
}

function validateProfileStateDomainMutation(replacement: ProfileStateDomainMutation): void {
  if (typeof replacement.domain !== 'string' || replacement.domain.length === 0) {
    throw new Error('Profile state domain name cannot be empty')
  }
  if (replacement.payload !== null && typeof replacement.payload !== 'string') {
    throw new Error(`Profile state domain payload is invalid: ${replacement.domain}`)
  }
  if (
    replacement.domainVersion !== undefined &&
    (!Number.isSafeInteger(replacement.domainVersion) || replacement.domainVersion < 1)
  ) {
    throw new Error('Profile state domain version is invalid')
  }
}
