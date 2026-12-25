import { expect, it } from 'vitest'
import { RECORDED_VERDICTS, type VerdictCase } from '../fixtures/approved-undo-turn'
import { proofReasons, type ProofReason } from './verification-contract'

const verdictOf = (name: VerdictCase) =>
  RECORDED_VERDICTS.cases[name].requirements.find(({ id }) => id === 'R4')!

it.each<[VerdictCase, ProofReason[]]>([
  ['met', []],
  ['restored', []],
  ['missingRun', ['no_review']],
  ['edited', ['files_changed']],
  ['lateAfterPass', ['files_changed']],
  ['late', ['changed_during_review']],
  ['lateRestored', ['changed_during_review']],
  ['partial', ['partly_met']],
  ['missing', ['not_met']],
  ['unsure', ['reviewer_unsure']],
  ['planChanged', ['check_changed']],
  ['configChanged', ['review_setup_changed']],
  ['corrected', ['corrected_since']],
  ['unreadable', ['workspace_unread']]
])('says why a requirement is not verified in the recorded case %s', (name, why) => {
  expect(proofReasons(verdictOf(name))).toEqual(why)
})

it('puts what matters most first, and never leaves an unverified requirement without a reason', () => {
  const edited = verdictOf('edited')
  const because = (...reasons: string[]) => proofReasons({ ...edited, reasons })
  expect(
    because('environment_changed', 'test_changed', 'requirement_changed', 'input_changed')
  ).toEqual(['files_changed', 'text_changed', 'check_changed', 'other_machine'])
  expect(because()).toEqual(['unknown'])
  expect(because('status_unavailable')).toEqual(['unknown'])
  expect(because('constructor', 'a_code_of_a_newer_host')).toEqual(['unknown'])
  // A pass that no longer applies is not a pass.
  expect(proofReasons({ ...edited, verdict: 'met', reasons: [] })).toEqual(['unknown'])
})
