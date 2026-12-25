import { describe, expect, it } from 'vitest'
import { assessCheckResult } from '../../packages/plugin-sdk/check-results'
import { CHECK_RESULT_FIXTURES } from '../../packages/plugin-sdk/check-results-fixtures'
import type { EvidenceGroup } from './adaptive-evidence-groups'
import type { ObservationValue } from './adaptive-observation'
import { checkResultConstraint, loopConstraints } from './loop-constraints'
import { PROTECTED_PATHS_UNVERIFIED } from './loop-progress'
import type { CheckOutcome } from './loop-types'
import { assessRubric } from './rubric-assessment'

type ConstraintInput = Parameters<typeof loopConstraints>[0]

const CHECK = { command: 'pnpm test', timeoutSeconds: 60, runWhen: 'every-iteration' as const }
const CONFIG: ConstraintInput['config'] = { done: { check: CHECK }, protectedPaths: ['tests/**'] }
const NO_CHANGES = { added: 0, removed: 0, files: [] }

function outcome(overrides: Partial<CheckOutcome> = {}): CheckOutcome {
  return {
    ran: true,
    pass: true,
    exitCode: 0,
    timedOut: false,
    stdoutTail: '',
    stderrTail: '',
    durationMs: 1,
    ...overrides
  }
}

function constraints(
  evidence: Partial<ConstraintInput['evidence']> = {},
  overrides: Partial<Omit<ConstraintInput, 'evidence'>> = {}
) {
  return loopConstraints({
    config: CONFIG,
    workspaceKind: 'git',
    evidence: { check: outcome(), diff: NO_CHANGES, protectedPathHits: [], ...evidence },
    adaptiveEvidence: null,
    ...overrides
  })
}

describe('loopConstraints', () => {
  it.each<[string, CheckOutcome | null, string, string | null]>([
    ['passed', outcome(), 'passed', null],
    ['failed', outcome({ pass: false, exitCode: 2 }), 'failed', 'exit_code:2'],
    [
      'timed out',
      outcome({ pass: false, exitCode: null, timedOut: true }),
      'failed',
      'check_timed_out'
    ],
    ['could not start', outcome({ ran: false, pass: false }), 'unknown', 'check_not_run'],
    ['was not claimed', null, 'unknown', 'check_not_run']
  ])('maps a check that %s', (_name, check, status, reason) => {
    expect(constraints({ check })[0]).toEqual({ id: 'check', status, reason })
  })

  it('separates a protected change from a change nobody could measure', () => {
    const status = (...args: Parameters<typeof constraints>) => constraints(...args)[1]?.status

    expect(status()).toBe('passed')
    expect(status({ protectedPathHits: ['tests/a.ts'] })).toBe('failed')
    expect(status({ diff: null, protectedPathHits: ['protected paths unverified'] })).toBe(
      'unknown'
    )
    expect(status({ protectedPathHits: [PROTECTED_PATHS_UNVERIFIED] })).toBe('unknown')
    expect(status({ diff: null })).toBe('unknown')
    expect(status({}, { workspaceKind: 'folder' })).toBe('unknown')
  })

  it('gives every configured constraint one row, so a rubric cannot pass without evidence', () => {
    const rows = constraints({ check: null, diff: null })
    const judged = assessRubric({
      rubric: {
        version: 1,
        id: 'brief',
        revision: 1,
        criteria: [
          {
            id: 'sources',
            name: 'Sources',
            role: 'mandatory',
            anchors: [
              { score: 0, observable: 'None' },
              { score: 1, observable: 'All' }
            ],
            passAt: 1,
            evidence: ['screenshot']
          }
        ],
        minimumScored: 0
      },
      artifacts: [{ id: 'shot', kind: 'screenshot', text: null, unavailable: null }],
      samples: [{ sources: { score: 1, evidence: [{ artifactId: 'shot' }], rationale: null } }],
      constraints: rows
    })

    expect(rows.map(({ id }) => id)).toEqual(['check', 'protected-paths'])
    expect(judged).toMatchObject({
      outcome: 'unknown',
      reasons: ['constraint_unknown:check', 'constraint_unknown:protected-paths'],
      criteria: [{ status: 'pass' }]
    })
  })

  it('covers adaptive constraints, whatever the user named them', () => {
    const command = { kind: 'command' as const, command: 'pnpm smoke', timeoutSeconds: 60 }
    const latency = { ...command, kind: 'metric' as const, unit: 'ms', bounds: { max: 100 } }
    const config: ConstraintInput['config'] = {
      done: {},
      protectedPaths: ['tests/**'],
      adaptive: {
        version: 1,
        evidenceScope: 'loop',
        objective: {
          kind: 'complete',
          signals: [{ id: 'tests', required: true, runWhen: 'every-iteration', probe: command }]
        },
        constraints: [
          { id: 'protected-paths', probe: command },
          { id: 'latency', probe: latency },
          { id: 'smoke', probe: command },
          { id: 'docs', probe: command }
        ]
      }
    }
    const observed: Record<string, ObservationValue> = {
      'protected-paths': { kind: 'pass' },
      latency: { kind: 'reading', value: 140, unit: 'ms' },
      smoke: { kind: 'unknown', reason: 'the command did not finish' }
    }
    const adaptiveEvidence: EvidenceGroup = {
      iteration: { n: 1, attempt: 0 },
      input: 'tree:1',
      observations: Object.entries(observed).map(([signalId, value], index) => ({
        seq: index + 1,
        round: 1,
        at: 0,
        iteration: { n: 1, attempt: 0 },
        scope: 'loop',
        objectiveRevision: 1,
        signalId,
        source: { kind: 'command', subject: signalId },
        input: 'tree:1',
        value,
        reliability: 'deterministic',
        evidence: [],
        outputTail: null
      }))
    }

    expect(constraints({}, { config, adaptiveEvidence })).toEqual([
      { id: 'protected-paths', status: 'passed', reason: null },
      { id: 'adaptive:protected-paths', status: 'passed', reason: null },
      { id: 'adaptive:latency', status: 'failed', reason: 'constraint_failed' },
      { id: 'adaptive:smoke', status: 'unknown', reason: 'constraint_unavailable' },
      { id: 'adaptive:docs', status: 'unknown', reason: 'constraint_unobserved' }
    ])
    expect(
      constraints({}, { config })
        .slice(1)
        .map(({ status }) => status)
    ).toEqual(['unknown', 'unknown', 'unknown', 'unknown'])
  })

  it('adds no row for a constraint the loop does not configure', () => {
    expect(constraints({}, { config: { done: {}, protectedPaths: [] } })).toEqual([])
  })
})

describe('checkResultConstraint', () => {
  it('passes only an applicable result and fails only a current failure', () => {
    const statuses = CHECK_RESULT_FIXTURES.map(({ name, result, expected }) => ({
      name,
      ...assessCheckResult(result, expected),
      status: checkResultConstraint('tests', assessCheckResult(result, expected)).status
    }))

    expect(
      statuses.filter(({ status, applicability }) =>
        applicability === 'applies' ? status !== 'passed' : status === 'passed'
      )
    ).toEqual([])
    expect(statuses.filter(({ status }) => status === 'failed').map(({ name }) => name)).toEqual([
      'failed status'
    ])
  })

  it('does not take a producer reason for the status', () => {
    expect(
      checkResultConstraint('tests', {
        applicability: 'not-certifying',
        reasons: ['status_canceled', 'status_failed']
      })
    ).toEqual({ id: 'tests', status: 'unknown', reason: 'status_canceled' })
  })
})
