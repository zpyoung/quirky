import { describe, expect, it } from 'vitest'
import {
  attemptActionKey,
  normalizeAttemptCommand,
  normalizeFailureOutput,
  readAttemptHistory,
  type AttemptHistoryEvent
} from '../../packages/plugin-sdk/attempt-history'
import { ATTEMPT_HISTORY_FIXTURES } from '../../packages/plugin-sdk/attempt-history-fixtures'
import {
  LoopAttemptSchema,
  amendLoopAttempt,
  checkFailureSignature,
  createLoopAttempt,
  toAttemptHistory,
  type LoopAttemptDraft
} from './loop-attempt'
import { findLoopAttemptSignals } from './loop-attempt-signals'
import type { CheckOutcome } from './loop-types'

function draft(n: number, overrides: Partial<LoopAttemptDraft> = {}): LoopAttemptDraft {
  return {
    loopId: 'loop-1',
    n,
    attempt: 1,
    scope: {
      objectiveRevision: 'objective-1',
      queueItemId: null,
      measureDefinition: 'pnpm test --token hunter2'
    },
    input: { identity: 'suite-1', parentCheckpoint: null, restored: false, steered: false },
    claimed: { hypothesis: null, approach: null },
    verified: {
      observations: [
        { id: 'tests', source: 'check', outcome: 'failed', reliability: 'stable', summary: null }
      ],
      measurement: null,
      delta: null,
      failureSignature: 'f'.repeat(64),
      treeAfter: null,
      changedPaths: 0,
      inScope: null
    },
    activity: 'work',
    time: { startedAt: 1, endedAt: 2, activeMs: 1, externalWaitMs: 0 },
    cost: { micros: null, quality: 'unavailable', operationIds: [] },
    disposition: 'unchanged',
    actionTaken: null,
    evidence: [],
    ...overrides
  }
}

function failedCheck(overrides: Partial<CheckOutcome> = {}): CheckOutcome {
  return {
    ran: true,
    pass: false,
    exitCode: 1,
    timedOut: false,
    stdoutTail: 'FAIL a.test.ts\n2 failed',
    stderrTail: '',
    durationMs: 10,
    ...overrides
  }
}

describe('createLoopAttempt', () => {
  it('never moves a claim into verified evidence', () => {
    const claimed = { hypothesis: 'all tests pass now', approach: 'done, score is 100' }
    const attempts = [1, 2, 3, 4].map((n) => createLoopAttempt(draft(n, { claimed })))
    expect(attempts[0]).toMatchObject({ claimed, verified: draft(1).verified })
    expect(
      findLoopAttemptSignals({ attempts, droppedAttempts: 0 }).map(({ signal }) => signal)
    ).toEqual(['stagnation'])
  })

  it.each([
    ['prefixed assignment', 'export DB_PASSWORD="hunter2 x"'],
    ['command flag', 'deploy --api-key hunter2'],
    ['header', 'Authorization: Bearer hunter2'],
    ['URL', 'clone https://bob:hunter2@example.com/repo'],
    ['URL without a user name', 'redis://:p!ss/hunter2@cache.internal'],
    ['signed link', 'get https://example.com/file?X-Amz-Signature=hunter2abcdef'],
    ['token split by color', 'gh\u001b[1mp_hunter2aaaaaaaaaaaaaaaaaaaaaaaa\u001b[0m'],
    ['web token', 'eyJhunter2aaaaaaa.eyJhunter2aaaaaaa.hunter2'],
    ['escaped JSON', '{\\"password\\":\\"hunter2\\"}'],
    ['provider key', 'use sk_live_hunter2aaaaaaaa'],
    ['dashed provider key', 'use pk-hunter2aaaaaaaaa'],
    ['cookie', 'curl -H "Cookie: session=hunter2"'],
    ['absolute path', 'open /Users/hunter2/secret.txt']
  ])('redacts credentials: %s', (_name, text) => {
    const attempt = createLoopAttempt(
      draft(1, {
        claimed: { hypothesis: text, approach: text },
        actionTaken: text,
        verified: {
          ...draft(1).verified,
          observations: [
            { id: text, source: 'check', outcome: 'failed', reliability: 'stable', summary: text }
          ]
        }
      })
    )
    expect(JSON.stringify(attempt)).not.toContain('hunter2')
  })

  it('keeps words that only look like a credential', () => {
    const approach = 'fix token refresh: set npm_config_cache'
    const attempt = createLoopAttempt(draft(1, { claimed: { hypothesis: null, approach } }))
    expect(attempt.claimed.approach).toBe(approach)
  })

  it('drops fields it does not know, such as reasoning, and still reads the row', () => {
    const attempt = createLoopAttempt(draft(1))
    expect(LoopAttemptSchema.parse({ ...attempt, reasoning: 'private' })).toEqual(attempt)
  })

  it('bounds lists, keeps failures first and says what it dropped', () => {
    const { verified } = draft(1)
    const observations = Array.from({ length: 25 }, (_, index) => ({
      id: `check-${index}`,
      source: 'check' as const,
      outcome: index === 24 ? ('failed' as const) : ('passed' as const),
      reliability: 'stable' as const,
      summary: 'x'.repeat(5000)
    }))
    const evidence = Array.from({ length: 18 }, (_, index) => ({
      kind: 'check' as const,
      ref: index === 0 ? 'cat /etc/passwd' : `iteration:${index}`
    }))
    const attempt = createLoopAttempt(
      draft(1, { verified: { ...verified, observations }, evidence })
    )
    expect(attempt.verified.observations).toHaveLength(20)
    expect(attempt.verified.observations[0]).toMatchObject({
      id: 'check-24',
      summary: 'x'.repeat(200)
    })
    expect(attempt.evidence).toHaveLength(16)
    expect(attempt.evidence[0]?.ref).toBe('iteration:1')
    const dropped = { observations: 5, evidence: 2, operationIds: 0 }
    expect(attempt.dropped).toEqual(dropped)
    expect(amendLoopAttempt(attempt, { actionTaken: 'paused: cap-cost' }).dropped).toEqual(dropped)
  })

  it('never stores half of a character at the length limit', () => {
    const approach = `${'x'.repeat(199)}\u{1f600}`
    const attempt = createLoopAttempt(draft(1, { claimed: { hypothesis: null, approach } }))
    expect(attempt.claimed.approach).toBe('x'.repeat(199))
  })

  it('refuses an unknown cost recorded as zero', () => {
    const cost = { micros: 0, quality: 'unavailable' as const, operationIds: [] }
    expect(() => createLoopAttempt(draft(1, { cost }))).toThrow('never zero')
  })
})

describe('checkFailureSignature', () => {
  it('ignores colors, times, durations and where the checkout is', () => {
    const signature = checkFailureSignature(
      failedCheck({
        stdoutTail:
          '\u001b[31mFAIL\u001b[0m /Users/a/repo/x.test.ts 12ms\nat 2026-12-24T10:00:01Z in 3.2s'
      })
    )
    expect(signature).toMatch(/^[0-9a-f]{64}$/)
    expect(
      checkFailureSignature(
        failedCheck({ stdoutTail: 'FAIL /srv/b/x.test.ts 7ms\nat 2027-01-02T03:04:05Z in 12.75s' })
      )
    ).toBe(signature)
  })

  it('ignores how a test runner split its time, but not another percentage', () => {
    const vitest = (duration: string, transform: number, coverage = 60) =>
      failedCheck({
        stdoutTail: `Coverage ${coverage}%\nDuration  ${duration} (transform ${transform}%, tests 5%)`
      })
    const signature = checkFailureSignature(vitest('1.25s', 77))
    expect(checkFailureSignature(vitest('981ms', 81))).toBe(signature)
    expect(checkFailureSignature(vitest('1.25s', 77, 61))).not.toBe(signature)
  })

  it('tells apart another count, file, line or exit code', () => {
    const outcomes = [
      failedCheck(),
      failedCheck({ stdoutTail: 'FAIL a.test.ts\n3 failed' }),
      failedCheck({ stdoutTail: 'FAIL b.test.ts\n2 failed' }),
      failedCheck({ stdoutTail: 'FAIL a.test.ts:12:5\n2 failed' }),
      failedCheck({ exitCode: 2 })
    ]
    expect(new Set(outcomes.map(checkFailureSignature)).size).toBe(outcomes.length)
  })

  it('ignores where a full tail happens to start', () => {
    const tail = (seconds: string) =>
      `${'x'.repeat(50)}\n`.repeat(200).concat(`2 failed in ${seconds}`).slice(-4000)
    expect(checkFailureSignature(failedCheck({ stdoutTail: tail('9.1s') }))).toBe(
      checkFailureSignature(failedCheck({ stdoutTail: tail('10.25s') }))
    )
  })

  it('has none for a pass, a check that did not run or a silent failure', () => {
    expect(checkFailureSignature(failedCheck({ pass: true, exitCode: 0 }))).toBeNull()
    expect(checkFailureSignature(failedCheck({ ran: false }))).toBeNull()
    expect(checkFailureSignature(failedCheck({ stdoutTail: '' }))).toBeNull()
  })
})

function sameActions(events: readonly AttemptHistoryEvent[]): string[][] {
  const groups = Map.groupBy(events, attemptActionKey)
  return [...groups]
    .filter(([key, group]) => key !== null && group.length > 1)
    .map(([, group]) => group.map(({ id }) => id))
}

describe('attempt history', () => {
  it.each(ATTEMPT_HISTORY_FIXTURES)('$name', ({ value, problem, sameActions: expected }) => {
    const reading = readAttemptHistory(value)
    expect(reading.problem).toBe(problem)
    expect(sameActions(reading.history?.events ?? [])).toEqual(expected)
  })

  it('normalizes spacing without touching quoted text or here-documents', () => {
    expect(normalizeAttemptCommand("  pnpm   test  -t 'a  b' ")).toBe("pnpm test -t 'a  b'")
    expect(normalizeAttemptCommand('python <<X\nif a:\n    b\nX')).toBe(
      'python <<X\nif a:\n    b\nX'
    )
  })

  it('keeps URLs and relative paths in a normalized failure', () => {
    const line = 'GET http://localhost/api/v1 from src/a/b.ts'
    expect(normalizeFailureOutput(line)).toBe(line)
  })

  it('exports loop checks that a matcher can read, without the command', () => {
    const attempts = [
      draft(1),
      draft(2, {
        disposition: 'crashed',
        verified: { ...draft(2).verified, observations: [], changedPaths: 3 }
      }),
      draft(3),
      draft(4, { input: { ...draft(4).input, identity: 'suite-2' } })
    ].map(createLoopAttempt)
    const history = toAttemptHistory(attempts, { droppedAttempts: 4, ending: 'running' })
    expect(readAttemptHistory(history)).toEqual({ history, problem: null })
    expect(history).toMatchObject({
      coverage: 'checks-only',
      events: [
        { kind: 'gap', reason: 'dropped', missing: 4 },
        { id: 'attempt:1:1', change: 'unchanged', outcome: 'failed' },
        { id: 'attempt:3:1', change: 'changed' },
        { id: 'attempt:4:1', change: 'unchanged' }
      ]
    })
    expect(sameActions(history.events)).toEqual([['attempt:1:1', 'attempt:3:1']])
    expect(JSON.stringify(history)).not.toContain('hunter2')
  })
})
