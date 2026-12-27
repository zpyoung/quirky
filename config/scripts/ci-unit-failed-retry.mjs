export const FAILED_FILE_RETRY_ENV = 'QUIRKY_UNIT_FAILED_FILE_RETRY'
export const FAILED_FILE_RETRY_ATTEMPT_ENV = 'QUIRKY_UNIT_FAILED_FILE_RETRY_ATTEMPT'
export const FAILED_FILE_RETRY_METRIC = 'unit-failed-file-retry-v1'

const RETRYABLE_STATES = new Set(['passed', 'failed', 'skipped'])

const isPlainObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function failedFileRetryEnabled(env = process.env) {
  return env[FAILED_FILE_RETRY_ENV] === '1' && env[FAILED_FILE_RETRY_ATTEMPT_ENV] !== '1'
}

// Retryable only for a completed failed run whose results cover the exact
// original shard assignment, with no unhandled (infra) errors.
export function planFailedFileRetry({ timing, assignment } = {}) {
  const blocked = (reason) => ({ retryable: false, reason, files: [] })
  if (!isPlainObject(timing) || !isPlainObject(timing.results)) {
    return blocked('missing-or-invalid-timing-report')
  }
  if (timing.unhandledErrors !== 0) {
    return blocked('unhandled-errors-present')
  }
  if (timing.status !== 'failed') {
    return blocked('timing-report-not-failed')
  }
  const entries = Object.entries(timing.results)
  if (entries.some(([file, state]) => !file || !RETRYABLE_STATES.has(state))) {
    return blocked('non-test-result-states-present')
  }
  const files = entries
    .filter(([, state]) => state === 'failed')
    .map(([file]) => file)
    .sort()
  if (!files.length) {
    return blocked('no-failed-test-files')
  }
  if (!Array.isArray(assignment?.shards) || !assignment.shards.length) {
    return blocked('missing-or-invalid-shard-assignment')
  }
  const { selectedShard, shards } = assignment
  if (
    !Number.isInteger(selectedShard) ||
    selectedShard < 1 ||
    selectedShard > shards.length ||
    timing.shard?.index !== selectedShard ||
    timing.shard?.count !== shards.length
  ) {
    return blocked('shard-mismatch')
  }
  const assigned = shards[selectedShard - 1]?.files
  if (!Array.isArray(assigned) || !assigned.every((file) => typeof file === 'string')) {
    return blocked('missing-or-invalid-shard-assignment')
  }
  if (
    assigned.length !== entries.length ||
    new Set(assigned).size !== assigned.length ||
    assigned.some((file) => !Object.hasOwn(timing.results, file))
  ) {
    return blocked('results-differ-from-original-assignment')
  }
  return { retryable: true, reason: 'failed-test-files-only', files }
}

// Passes only when the retry report proves every retried file ran and passed.
export function verifyRetryTiming({ timing, files } = {}) {
  const failed = (reason) => ({ passed: false, reason })
  if (!isPlainObject(timing) || !isPlainObject(timing.results)) {
    return failed('missing-or-invalid-retry-timing-report')
  }
  if (timing.unhandledErrors !== 0) {
    return failed('unhandled-errors-present')
  }
  if (timing.status !== 'passed') {
    return failed('retry-timing-not-passed')
  }
  const expected = new Set(files)
  const actual = Object.keys(timing.results)
  if (
    actual.length !== expected.size ||
    actual.some((file) => !expected.has(file)) ||
    actual.some((file) => timing.results[file] !== 'passed')
  ) {
    return failed('retry-did-not-pass-every-failed-file')
  }
  return { passed: true, reason: 'every-failed-file-passed-on-retry' }
}

// Drop --shard so only the failed files run here instead of being rebalanced
// across shards; all other args stay identical to the original invocation.
export function buildRetryArgs(args, files) {
  const kept = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--shard') {
      index += 1
    } else if (!arg.startsWith('--shard=')) {
      kept.push(arg)
    }
  }
  for (const file of files) {
    if (!kept.includes(file)) {
      kept.push(file)
    }
  }
  return kept
}

export function formatRetrySummary(evidence) {
  const files = evidence.files.map((file) => `- \`${file}\``).join('\n')
  return [
    '### PR unit shard failed-file retry',
    '',
    `- Outcome: ${evidence.outcome} (${evidence.reason})`,
    `- Original exit code: ${evidence.originalExitCode}`,
    `- Retry exit code: ${evidence.retryExitCode ?? 'not run'}`,
    `- Retried files (${evidence.files.length}):`,
    files || '- none',
    '- Evidence: `ci-shards/unit-failed-retry.json` in this shard artifact',
    ''
  ].join('\n')
}
