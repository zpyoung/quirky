import { describe, expect, it } from 'vitest'
import { assessCheckResult, type CheckExpectation } from '../packages/plugin-sdk/check-results'
import {
  CHECK_RESULT_FIXTURES,
  PIPELINE_GATE_RESULT
} from '../packages/plugin-sdk/check-results-fixtures'
import { assessRequiredChecks } from './required-check-assessment'

const digest = (character: string) => character.repeat(64)

function expectation(memberKey: string): CheckExpectation {
  return {
    version: 1,
    checkId: 'verify:tests-pass',
    member: { key: memberKey, host: 'local' },
    input: { kind: 'folder-manifest', manifest: digest('a') },
    testDigest: digest('b'),
    configDigest: digest('c'),
    environment: 'snapshot:local',
    requirementRevision: null,
    grant: null,
    attempt: 1
  }
}

function passed(expected: CheckExpectation, observedAt = '2026-12-24T10:00:00.000Z') {
  return { ...expected, status: 'passed', reason: null, observedAt, evidence: [] }
}

describe('check result fixtures', () => {
  it.each(CHECK_RESULT_FIXTURES)('$name', ({ result, expected, applicability, reasons }) => {
    expect(assessCheckResult(result, expected)).toEqual({ applicability, reasons })
  })

  it('gives a harness-neutral consumer the same verdict for the same pair', () => {
    for (const { name, result, expected, applicability, reasons } of CHECK_RESULT_FIXTURES) {
      const current = assessCheckResult(result, expected)
      // The consumer finds records by check and member, so a different one is simply missing.
      if (current.reasons.some((reason) => reason.endsWith('_mismatch'))) {
        continue
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: malformed expectations are deliberate fixtures.
      const required = expected as CheckExpectation
      expect(assessRequiredChecks([required], [result])[0], name).toMatchObject({
        applicability,
        reasons
      })
    }
  })
})

describe('assessRequiredChecks', () => {
  const service = expectation('service')
  const web = expectation('web')
  const records = [passed(service), passed(web)]

  it('invalidates only the member whose input changed', () => {
    const edited = { ...web, input: { kind: 'folder-manifest' as const, manifest: digest('d') } }

    expect(assessRequiredChecks([service, edited], records)).toMatchObject([
      { applicability: 'applies' },
      { applicability: 'stale', reasons: ['input_changed'] }
    ])
  })

  it('lets a newer stale mark for these inputs withdraw an older pass', () => {
    const withdrawn = { ...passed(service, '2026-12-24T11:00:00.000Z'), status: 'stale' }

    expect(assessRequiredChecks([service], [passed(service), withdrawn])[0]).toMatchObject({
      applicability: 'stale',
      reasons: ['marked_stale']
    })
  })

  it('keeps a current pass over a later stale mark about other inputs', () => {
    const other = { ...service, input: { kind: 'folder-manifest' as const, manifest: digest('d') } }
    const withdrawn = { ...passed(other, '2026-12-24T11:00:00.000Z'), status: 'stale' }

    expect(assessRequiredChecks([service], [passed(service), withdrawn])[0]).toMatchObject({
      applicability: 'applies'
    })
  })

  it('assesses every check when one record carries a time that is not text', () => {
    const broken = { ...passed(service), observedAt: { toString: 1, valueOf: 1 } }

    expect(assessRequiredChecks([service, web], [...records, broken])).toMatchObject([
      { applicability: 'unavailable', reasons: ['malformed_result'] },
      { applicability: 'applies' }
    ])
  })

  it('lets the record that does not certify win when two share a time', () => {
    const failed = { ...passed(service), status: 'failed', reason: 'check_failed' }

    expect(assessRequiredChecks([service], [passed(service), failed])[0]).toMatchObject({
      applicability: 'not-certifying',
      reasons: ['status_failed', 'check_failed']
    })
  })

  it('blocks a pass with a record for these inputs whose time cannot be read', () => {
    const failed = { ...passed(service, 'later'), status: 'failed', reason: 'check_failed' }
    const edited = {
      ...service,
      input: { kind: 'folder-manifest' as const, manifest: digest('d') }
    }

    expect(assessRequiredChecks([service], [passed(service), failed])[0]).toMatchObject({
      applicability: 'unavailable',
      reasons: ['malformed_result']
    })
    expect(
      assessRequiredChecks([service], [passed(service), passed(edited, 'later')])[0]
    ).toMatchObject({ applicability: 'applies' })
  })

  it('never certifies a check no harness recorded', () => {
    expect(assessRequiredChecks([service], [passed(web), null, 'passed'])[0]).toMatchObject({
      applicability: 'unavailable',
      reasons: ['missing_result']
    })
  })

  it('does not let a late pass for old inputs hide the newer result for these', () => {
    const failed = { ...passed(service), status: 'failed', reason: 'check_failed' }
    const late = passed(
      { ...service, input: { kind: 'folder-manifest', manifest: digest('d') } },
      '2026-12-24T11:00:00.000Z'
    )

    expect(assessRequiredChecks([service], [failed, late])[0]).toMatchObject({
      applicability: 'not-certifying',
      reasons: ['status_failed', 'check_failed']
    })
  })
})

describe('a result Pipelines produced', () => {
  const {
    status: _status,
    reason: _reason,
    observedAt: _observedAt,
    evidence: _evidence,
    ...current
  } = PIPELINE_GATE_RESULT
  const other = digest('e')

  // The reasons match the Pipeline's own cases in gate-check-result.test.ts.
  it.each<[string, Partial<CheckExpectation>, string, string[]]>([
    ['nothing changed', {}, 'applies', []],
    ['the test', { testDigest: other }, 'stale', ['test_changed']],
    ['the gate config', { configDigest: other }, 'stale', ['config_changed']],
    ['the grant', { grant: null }, 'stale', ['grant_changed']],
    ['the environment', { environment: 'snapshot:other' }, 'stale', ['environment_changed']],
    [
      'the commit',
      { input: { kind: 'git-worktree', base: null, head: 'b'.repeat(40), changes: 'clean' } },
      'stale',
      ['input_changed']
    ],
    [
      'an uncommitted edit',
      { input: { kind: 'unavailable', reason: 'dirty_content_unknown' } },
      'unavailable',
      ['current_input_unavailable', 'dirty_content_unknown']
    ],
    // Records are looked up by member, so another member simply has none.
    ['the member', { member: { key: 'web', host: 'local' } }, 'unavailable', ['missing_result']]
  ])('is judged the same after %s', (_name, change, applicability, reasons) => {
    expect(
      assessRequiredChecks([{ ...current, ...change }], [PIPELINE_GATE_RESULT])[0]
    ).toMatchObject({ applicability, reasons })
  })
})
