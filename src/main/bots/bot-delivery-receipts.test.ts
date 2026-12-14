import { describe, expect, it } from 'vitest'
import type { AgentJournalSubmission } from '../../shared/agent-session-journal-types'
import { newMercuryAdmission, type MercuryStoredAdmission } from '../mercury/mercury-session-store'
import { botReceiptFromEvidence } from './bot-delivery-receipts'

function submission(
  dispatchState: AgentJournalSubmission['dispatchState']
): AgentJournalSubmission {
  return {
    clientMessageId: '1765000000000-0123456789abcdef0123456789abcdef',
    fence: 1,
    payloadFingerprint: 'fingerprint',
    dispatchState,
    providerItemId: null,
    reason: null,
    submittedAt: 1,
    resolvedAt: null
  }
}

function admission(patch: Partial<MercuryStoredAdmission>): MercuryStoredAdmission {
  return { ...newMercuryAdmission('Wake', 1, 'quirky-submit-fixed'), ...patch }
}

const admitted = admission({
  admissionId: 'adm-1',
  state: 'started',
  executionGeneration: 2,
  authorityEpoch: 5
})

describe('what a send proves', () => {
  it('adopts Mercury’s own admission even when the host journal was evicted', () => {
    expect(
      botReceiptFromEvidence({
        receiver: 'mercury',
        hostRecord: false,
        submission: undefined,
        mercury: admitted
      })
    ).toEqual({
      state: 'accepted',
      receipt: {
        kind: 'mercury',
        clientMessageId: null,
        admissionId: 'adm-1',
        executionGeneration: 2,
        authorityEpoch: 5
      }
    })
  })

  it.each([
    ['an unconfirmed Mercury send with no host row', undefined, admission({ unconfirmed: true })],
    [
      'an admission id without its generation',
      submission('accepted'),
      admission({ admissionId: 'adm-1', executionGeneration: null, authorityEpoch: null })
    ],
    ['a host acceptance Mercury holds no admission for', submission('accepted'), null],
    ['a Mercury profile that could not be asked', submission('rejected'), undefined],
    [
      'a host refusal while Mercury still holds the send',
      submission('rejected'),
      admission({ sentOn: { instanceId: 'owner-1', authorityEpoch: 1 } })
    ]
  ])('stays unknown for %s', (_case, journal, mercury) => {
    expect(
      botReceiptFromEvidence({
        receiver: 'mercury',
        hostRecord: true,
        submission: journal,
        mercury
      })
    ).toEqual({ state: 'unknown' })
  })

  it('takes a refusal before admission, or a send that never left, as proof nothing ran', () => {
    expect(
      botReceiptFromEvidence({
        receiver: 'mercury',
        hostRecord: false,
        submission: undefined,
        mercury: admission({ state: 'terminal', outcome: 'not_sent' })
      })
    ).toEqual({ state: 'absent' })
    expect(
      botReceiptFromEvidence({
        receiver: 'mercury',
        hostRecord: true,
        submission: submission('rejected'),
        mercury: null
      })
    ).toEqual({ state: 'absent' })
  })

  it('never reads a missing Claude chat or journal row as proof that nothing ran', () => {
    expect(
      botReceiptFromEvidence({ receiver: 'claude', hostRecord: false, submission: undefined })
    ).toEqual({ state: 'unknown' })
    expect(
      botReceiptFromEvidence({ receiver: 'claude', hostRecord: true, submission: undefined })
    ).toEqual({ state: 'unknown' })
    expect(
      botReceiptFromEvidence({
        receiver: 'claude',
        hostRecord: true,
        submission: submission('pending')
      })
    ).toEqual({ state: 'unknown' })
    expect(
      botReceiptFromEvidence({
        receiver: 'claude',
        hostRecord: true,
        submission: submission('rejected')
      })
    ).toEqual({ state: 'absent' })
  })
})
