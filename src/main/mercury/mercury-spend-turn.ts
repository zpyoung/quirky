// How one admitted turn may spend. On an owner that meters its calls the turn gets a grant minted
// for exactly its session and submission, and nothing else spends under it. An owner that doesn't
// meter gets no grant, so it may run a turn only while it has no paid route at all.

import type { MercuryBilling, MercuryProvider } from '../../shared/mercury-connections'
import type { MercurySpendRefusal } from '../../shared/mercury-spend'
import type { MercurySpendLedger, MercurySpendTrigger } from './mercury-spend-ledger'

export type MercurySpendAuthorization = { token: string | null } | { refused: MercurySpendRefusal }

/** What one submission needs from the turn it belongs to. */
export type MercurySubmissionSpend = {
  /** Once per send, before it leaves: the grant to submit with, or why it may not be sent. */
  authorize(input: {
    sessionId: string
    submissionId: string
    hard: boolean
  }): MercurySpendAuthorization
  admitted(admissionId: string): void
  close(): void
}

export type MercurySpendTurnContext = {
  ledger: MercurySpendLedger
  profileKey: string
  /** The route the profile's owner runs on now, or null before it launched. */
  launchId: () => string | null
  actor: string
  role: 'avatar' | 'bot'
  trigger: MercurySpendTrigger
  turnKey: string
  model: string
  provider?: MercuryProvider
  billing?: MercuryBilling
  assignmentId: string | null
  parentGrantHash: string | null
  capMicros: number | null
  onMode: (hard: boolean) => void
}

export function mercurySpendTurn(context: MercurySpendTurnContext): MercurySubmissionSpend {
  const { ledger, profileKey } = context
  const grants = new Map<string, { token: string; grantHash: string }>()
  const authorize: MercurySubmissionSpend['authorize'] = ({ sessionId, submissionId, hard }) => {
    context.onMode(hard)
    if (hard) {
      const held = grants.get(submissionId)
      if (held) {
        return { token: held.token }
      }
      const launchId = context.launchId()
      if (launchId === null) {
        return { refused: 'grant-missing' }
      }
      const minted = ledger.mintGrant({
        profileKey,
        launchId,
        actor: context.actor,
        role: context.role,
        trigger: context.trigger,
        sessionId,
        submissionId,
        assignmentId: context.assignmentId,
        parentGrantHash: context.parentGrantHash,
        capMicros: context.capMicros,
        model: context.model,
        ...(context.provider !== undefined ? { provider: context.provider } : {}),
        ...(context.billing !== undefined ? { billing: context.billing } : {})
      })
      if ('refused' in minted) {
        return minted
      }
      grants.set(submissionId, minted)
      return { token: minted.token }
    }
    // a paid route without metering would spend unattributed, and the relay refuses its calls too;
    // work you didn't send needs hard limits even where nothing could be billed
    if (
      context.launchId() !== null ||
      context.trigger !== 'owner' ||
      context.assignmentId !== null
    ) {
      return { refused: 'grant-missing' }
    }
    return { token: null }
  }
  return {
    authorize: (input) => {
      try {
        return authorize(input)
      } catch {
        return { refused: 'ledger-unavailable' }
      }
    },
    admitted: (admissionId) => {
      for (const grant of grants.values()) {
        try {
          if (!ledger.bindAdmission(grant.grantHash, admissionId)) {
            ledger.closeGrant(grant.grantHash)
          }
        } catch {
          // an unwritable record refuses the grant's next call anyway
        }
      }
    },
    close: () => {
      for (const grant of grants.values()) {
        try {
          ledger.closeGrant(grant.grantHash)
        } catch {
          // a vanished holder's grants are closed by the next heartbeat of any holder
        }
      }
    }
  }
}
