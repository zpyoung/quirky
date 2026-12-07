import { describe, expect, it } from 'vitest'
import { classifyTestRunnerOutcome, parseFailedTestCount } from './pipeline-test-outcome'

describe('parseFailedTestCount', () => {
  it('recognizes all 9 runner test-level failure formats', () => {
    expect(parseFailedTestCount('      Tests  2 failed | 5 passed (7)\n')).toBe(2)
    expect(parseFailedTestCount('Tests:       12 failed, 3 passed, 15 total\n')).toBe(12)
    expect(parseFailedTestCount('  3 failing\n')).toBe(3)
    expect(parseFailedTestCount('=== 4 failed, 10 passed in 1.23s ===\n')).toBe(4)
    expect(parseFailedTestCount('2 failed, 1 passed in 0.14s\n')).toBe(2)
    expect(
      parseFailedTestCount(
        '--- FAIL: TestAlpha (0.00s)\n    --- FAIL: TestAlpha/sub (0.00s)\nFAIL\texample/pkg\t0.01s\n'
      )
    ).toBe(2)
    expect(parseFailedTestCount('test result: FAILED. 5 passed; 3 failed; 0 ignored\n')).toBe(3)
    expect(parseFailedTestCount('5 examples, 2 failures\n')).toBe(2)
    expect(parseFailedTestCount('1 example, 1 failure\n')).toBe(1)
    expect(parseFailedTestCount(' 1 pass\n 4 fail\n')).toBe(4)
    expect(parseFailedTestCount('# tests 5\n# pass 3\n# fail 2\n')).toBe(2)
  })

  it('ignores vitest import errors and jest suite errors with no test-level failures', () => {
    expect(
      parseFailedTestCount(
        'FAIL  src/foo.test.ts [ src/foo.test.ts ]\nError: Cannot find module\n Test Files  1 failed (1)\n      Tests  no tests\n'
      )
    ).toBe(0)
    expect(
      parseFailedTestCount('Test Suites: 1 failed, 1 total\nTests:       0 total\n')
    ).toBe(0)
  })

  it('strips ANSI color codes and inspects only the last 200 lines', () => {
    const colored = '\u001b[31m      Tests  1 failed\u001b[39m | \u001b[32m2 passed\u001b[39m\n'
    expect(parseFailedTestCount(colored)).toBe(1)

    const oldFailure = '      Tests  5 failed (5)\n'
    const filler = Array.from({ length: 205 }, (_, i) => `ok line ${i}`).join('\n')
    expect(parseFailedTestCount(`${oldFailure}${filler}\n`)).toBe(0)
  })
})

describe('classifyTestRunnerOutcome', () => {
  it('applies ordered rules for timeout, spawn error, 126/127, exit 0, custom pattern, and counts', () => {
    expect(
      classifyTestRunnerOutcome({
        exitCode: 0,
        timedOut: true,
        output: 'Tests  0 failed'
      })
    ).toBe('check-error')

    expect(
      classifyTestRunnerOutcome({
        exitCode: 1,
        timedOut: false,
        spawnError: true,
        output: 'Tests  1 failed'
      })
    ).toBe('check-error')

    expect(
      classifyTestRunnerOutcome({
        exitCode: 127,
        timedOut: false,
        output: 'Tests  1 failed'
      })
    ).toBe('check-error')

    expect(
      classifyTestRunnerOutcome({
        exitCode: 126,
        timedOut: false,
        output: 'Permission denied'
      })
    ).toBe('check-error')

    expect(
      classifyTestRunnerOutcome({
        exitCode: 0,
        timedOut: false,
        output: ''
      })
    ).toBe('passed')

    expect(
      classifyTestRunnerOutcome({
        exitCode: 1,
        timedOut: false,
        output: '\u001b[31mCUSTOM_ASSERTION_BOOM\u001b[39m',
        failedTestPattern: 'CUSTOM_ASSERTION_BOOM'
      })
    ).toBe('test-failed')

    expect(
      classifyTestRunnerOutcome({
        exitCode: 1,
        timedOut: false,
        output: ' Test Files  1 failed (1)\n'
      })
    ).toBe('check-error')

    expect(
      classifyTestRunnerOutcome({
        exitCode: 1,
        timedOut: false,
        output: 'Test Suites: 1 failed, 1 total\n'
      })
    ).toBe('check-error')

    expect(
      classifyTestRunnerOutcome({
        exitCode: 1,
        timedOut: false,
        output: '      Tests  1 failed | 1 passed (2)\n'
      })
    ).toBe('test-failed')
  })
})
