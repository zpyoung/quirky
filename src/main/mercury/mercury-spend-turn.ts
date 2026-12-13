// How one admitted turn may spend. On an owner that meters its calls the turn gets a grant minted
// for exactly its session and submission, and nothing else spends under it. On an older owner a
// turn you sent gets the profile's single owner-turn window instead, and only while nothing that
// needs attribution applies to the profile.

import type { MercurySpendRefusal } from '../../shared/mercury-spend'
import type { LedgerSpendGate } from './mercury-spend-gate'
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
  gate: LedgerSpendGate
  profileKey: string
  /** The route the profile's owner runs on now, or null before it launched. */
  launchId: () => string | null
  actor: string
  role: 'avatar' | 'bot'
  trigger: MercurySpendTrigger
  turnKey: string
  model: string
  assignmentId: string | null
  parentGrantHash: string | null
  capMicros: number | null
  onMode: (hard: boolean) => void
}

export function mercurySpendTurn(context: MercurySpendTurnContext): MercurySubmissionSpend {
  const { ledger, profileKey } = context
  const grants = new Map<string, { token: string; grantHash: string }>()
  let closeWindow: (() => void) | null = null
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
        model: context.model
      })
      if ('refused' in minted) {
        return minted
      }
      grants.set(submissionId, minted)
      return { token: minted.token }
    }
    const controls = ledger.controls(profileKey)
    // once a profile ran metered, or relies on a cap only attribution can enforce, no older
    // owner may run it on the profile-wide window
    if (
      context.trigger !== 'owner' ||
      context.assignmentId !== null ||
      controls.hardRequired ||
      controls.unattended ||
      controls.turnLimitMicros !== null
    ) {
      return { refused: 'grant-missing' }
    }
    try {
      closeWindow ??= context.gate.openOwnerTurn(profileKey, context.turnKey)
    } catch {
      // another turn took the window after this one was opened
      return { refused: 'attribution-mismatch' }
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
      closeWindow?.()
      closeWindow = null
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
