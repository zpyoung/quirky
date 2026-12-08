import { stripAnsiEscapeSequences } from '../../shared/ansi-escape-sequences'

const SUMMARY_LINE_LIMIT = 200

const VITEST_JEST_PATTERN = /^\s*Tests:?\s+(?:.*?\b)?(\d+)\s+failed\b/
const MOCHA_PATTERN = /^\s*(\d+)\s+failing\b/
const PYTEST_PATTERN = /^=+ .*?\b(\d+)\s+failed\b.* =+$/
const GO_TEST_LINE_PATTERN = /^\s*--- FAIL: \S+/
const CARGO_PATTERN = /^test result: FAILED\. \d+ passed; (\d+) failed/
const RSPEC_PATTERN = /^\d+ examples?, (\d+) failures?/
const PYTEST_QUIET_PATTERN = /^(\d+) failed\b.* in [\d.]+s/
const BUN_TEST_PATTERN = /^\s*(\d+)\s+fail\b/
const NODE_TEST_PATTERN = /^# fail (\d+)/

const COUNT_PATTERNS: readonly RegExp[] = [
  VITEST_JEST_PATTERN,
  MOCHA_PATTERN,
  PYTEST_PATTERN,
  CARGO_PATTERN,
  RSPEC_PATTERN,
  PYTEST_QUIET_PATTERN,
  BUN_TEST_PATTERN,
  NODE_TEST_PATTERN
]

function countFailedTestsInPlainText(plain: string): number {
  const lines = plain.split(/\r?\n/).slice(-SUMMARY_LINE_LIMIT)
  let failed = 0

  for (const line of lines) {
    if (GO_TEST_LINE_PATTERN.test(line)) {
      failed += 1
      continue
    }
    for (const pattern of COUNT_PATTERNS) {
      const match = pattern.exec(line)
      if (match) {
        failed += Number.parseInt(match[1], 10)
        break
      }
    }
  }

  return failed
}

export function parseFailedTestCount(output: string): number {
  return countFailedTestsInPlainText(stripAnsiEscapeSequences(output))
}

export function classifyTestRunnerOutcome(args: {
  exitCode: number | null
  timedOut: boolean
  spawnError?: boolean
  output: string
  failedTestPattern?: string
}): 'passed' | 'test-failed' | 'check-error' {
  if (args.timedOut || args.spawnError || args.exitCode === 126 || args.exitCode === 127) {
    return 'check-error'
  }
  if (args.exitCode === 0) {
    return 'passed'
  }

  const plain = stripAnsiEscapeSequences(args.output)
  if (args.failedTestPattern !== undefined && args.failedTestPattern.length > 0) {
    try {
      if (new RegExp(args.failedTestPattern).test(plain)) {
        return 'test-failed'
      }
    } catch {
      // Invalid custom pattern falls through to standard runner classification.
    }
  }

  if (countFailedTestsInPlainText(plain) > 0) {
    return 'test-failed'
  }
  return 'check-error'
}
