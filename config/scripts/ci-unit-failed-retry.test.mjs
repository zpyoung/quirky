import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcessSync } from '@quirky/process-host'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildRetryArgs,
  failedFileRetryEnabled,
  formatRetrySummary,
  planFailedFileRetry,
  verifyRetryTiming
} from './ci-unit-failed-retry.mjs'

const timing = (overrides = {}) => ({
  status: 'failed',
  unhandledErrors: 0,
  shard: { index: 2, count: 3 },
  results: {
    'src/a.test.ts': 'passed',
    'src/b.test.ts': 'failed',
    'src/c.test.ts': 'failed'
  },
  ...overrides
})

const assignment = {
  selectedShard: 2,
  shards: [
    { files: ['src/z.test.ts'] },
    { files: ['src/a.test.ts', 'src/b.test.ts', 'src/c.test.ts'] },
    { files: ['src/y.test.ts'] }
  ]
}

describe('failed-file retry planning', () => {
  it('retries exactly the failed files from the original shard assignment', () => {
    expect(planFailedFileRetry({ timing: timing(), assignment })).toEqual({
      retryable: true,
      reason: 'failed-test-files-only',
      files: ['src/b.test.ts', 'src/c.test.ts']
    })
  })

  it.each([
    ['missing timing report', undefined, assignment, 'missing-or-invalid-timing-report'],
    ['unhandled errors', timing({ unhandledErrors: 2 }), assignment, 'unhandled-errors-present'],
    ['stopped run', timing({ status: 'stopped' }), assignment, 'timing-report-not-failed'],
    [
      'unknown file state',
      timing({ results: { 'src/b.test.ts': 'unknown' } }),
      assignment,
      'non-test-result-states-present'
    ],
    [
      'no failed files',
      timing({ results: { 'src/b.test.ts': 'passed' } }),
      assignment,
      'no-failed-test-files'
    ],
    ['missing assignment', timing(), undefined, 'missing-or-invalid-shard-assignment'],
    ['shard mismatch', timing({ shard: { index: 1, count: 3 } }), assignment, 'shard-mismatch'],
    [
      'failed file outside the assignment',
      timing({ results: { 'src/outside.test.ts': 'failed' } }),
      assignment,
      'results-differ-from-original-assignment'
    ],
    [
      'assigned file missing from results',
      timing({ results: { 'src/a.test.ts': 'passed', 'src/b.test.ts': 'failed' } }),
      assignment,
      'results-differ-from-original-assignment'
    ]
  ])('never masks %s', (_label, report, manifest, reason) => {
    expect(planFailedFileRetry({ timing: report, assignment: manifest })).toEqual({
      retryable: false,
      reason,
      files: []
    })
  })

  it('is enabled only by the workflow flag and never re-enters on the retry itself', () => {
    expect(failedFileRetryEnabled({ QUIRKY_UNIT_FAILED_FILE_RETRY: '1' })).toBe(true)
    expect(failedFileRetryEnabled({})).toBe(false)
    expect(
      failedFileRetryEnabled({
        QUIRKY_UNIT_FAILED_FILE_RETRY: '1',
        QUIRKY_UNIT_FAILED_FILE_RETRY_ATTEMPT: '1'
      })
    ).toBe(false)
  })
})

describe('retry arguments and verification', () => {
  it('drops --shard but keeps the original invocation otherwise', () => {
    expect(
      buildRetryArgs(
        ['run', '--config', 'config/vitest.config.ts', '--shard=2/3', '--maxWorkers=4'],
        ['src/b.test.ts']
      )
    ).toEqual(['run', '--config', 'config/vitest.config.ts', '--maxWorkers=4', 'src/b.test.ts'])
    expect(buildRetryArgs(['run', '--shard', '2/3'], ['src/b.test.ts'])).toEqual([
      'run',
      'src/b.test.ts'
    ])
    expect(buildRetryArgs(['run', 'src/b.test.ts'], ['src/b.test.ts'])).toEqual([
      'run',
      'src/b.test.ts'
    ])
  })

  it('requires every retried file to have passed in the retry report', () => {
    const files = ['src/b.test.ts', 'src/c.test.ts']
    expect(
      verifyRetryTiming({
        timing: {
          status: 'passed',
          unhandledErrors: 0,
          results: { 'src/b.test.ts': 'passed', 'src/c.test.ts': 'passed' }
        },
        files
      })
    ).toEqual({ passed: true, reason: 'every-failed-file-passed-on-retry' })
    for (const report of [
      undefined,
      { status: 'passed', unhandledErrors: 1, results: {} },
      { status: 'failed', unhandledErrors: 0, results: { 'src/b.test.ts': 'failed' } },
      { status: 'passed', unhandledErrors: 0, results: { 'src/b.test.ts': 'passed' } },
      {
        status: 'passed',
        unhandledErrors: 0,
        results: { 'src/b.test.ts': 'passed', 'src/c.test.ts': 'skipped' }
      }
    ]) {
      expect(verifyRetryTiming({ timing: report, files }).passed).toBe(false)
    }
  })

  it('formats visible summary evidence', () => {
    const summary = formatRetrySummary({
      outcome: 'passed-on-retry',
      reason: 'every-failed-file-passed-on-retry',
      files: ['src/b.test.ts'],
      originalExitCode: 1,
      retryExitCode: 0
    })
    expect(summary).toContain('passed-on-retry')
    expect(summary).toContain('src/b.test.ts')
    expect(summary).toContain('ci-shards/unit-failed-retry.json')
  })
})

const directories = []

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function fakeBunScenario(mode) {
  const directory = mkdtempSync(join(tmpdir(), 'unit-retry-'))
  directories.push(directory)
  const bin = join(directory, 'bin')
  mkdirSync(bin)
  // Copy run-vitest with every relative import it needs, plus the
  // @quirky/process-host package, so the run is isolated in the temp root.
  const copiedScripts = join(directory, 'config/scripts')
  mkdirSync(copiedScripts, { recursive: true })
  for (const name of ['run-vitest.mjs', 'ci-unit-failed-retry.mjs', 'ci-shard-assignment.mjs']) {
    writeFileSync(
      join(copiedScripts, name),
      readFileSync(join(process.cwd(), 'config/scripts', name))
    )
  }
  mkdirSync(join(directory, 'node_modules/@quirky'), { recursive: true })
  symlinkSync(
    join(process.cwd(), 'node_modules/@quirky/process-host'),
    join(directory, 'node_modules/@quirky/process-host'),
    'dir'
  )
  const script = [
    '#!/usr/bin/env node',
    "const fs = require('node:fs')",
    "const path = require('node:path')",
    "fs.appendFileSync(process.env.FAKE_BUN_LOG, JSON.stringify({ args: process.argv.slice(2), attempt: process.env.QUIRKY_UNIT_FAILED_FILE_RETRY_ATTEMPT ?? null, balance: process.env.QUIRKY_BALANCE_UNIT_SHARDS ?? null, retryFlag: process.env.QUIRKY_UNIT_FAILED_FILE_RETRY ?? null }) + '\\n')",
    "if (process.env.FAKE_BUN_MODE === 'signal') process.kill(process.pid, 'SIGTERM')",
    'const counter = process.env.FAKE_BUN_COUNTER',
    "const run = fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) + 1 : 1",
    'fs.writeFileSync(counter, String(run))',
    'let report = process.env.QUIRKY_UNIT_TIMING_REPORT',
    'if (!path.isAbsolute(report)) report = path.join(process.cwd(), report)',
    'fs.mkdirSync(path.dirname(report), { recursive: true })',
    "const failed = { status: 'failed', unhandledErrors: 0, shard: { index: 2, count: 3 }, results: { 'src/a.test.ts': 'passed', 'src/b.test.ts': 'failed', 'src/c.test.ts': 'failed' } }",
    "if (process.env.FAKE_BUN_MODE === 'unhandled') failed.unhandledErrors = 1",
    'if (run === 1) { fs.writeFileSync(report, JSON.stringify(failed)); process.exit(1) }',
    "if (process.env.FAKE_BUN_MODE === 'missing-report') process.exit(0)",
    "fs.writeFileSync(report, JSON.stringify({ status: 'passed', unhandledErrors: 0, shard: { index: 1, count: 1 }, results: { 'src/b.test.ts': 'passed', 'src/c.test.ts': 'passed' } }))"
  ].join('\n')
  const bun = join(bin, 'bun')
  writeFileSync(bun, script)
  chmodSync(bun, 0o755)
  const manifestPath = join(directory, 'assignment.json')
  writeFileSync(manifestPath, JSON.stringify(assignment))
  const evidencePath = join(directory, 'unit-failed-retry.json')
  const summaryPath = join(directory, 'summary.md')
  const logPath = join(directory, 'calls.log')
  const result = runProcessSync({
    program: process.env.QUIRKY_TEST_NODE_EXECUTABLE ?? process.execPath,
    args: [
      join(directory, 'config/scripts/run-vitest.mjs'),
      'run',
      '--config',
      'config/vitest.config.ts',
      '--shard=2/3',
      '--maxWorkers=4'
    ],
    cwd: directory,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      FAKE_BUN_LOG: logPath,
      FAKE_BUN_COUNTER: join(directory, 'counter'),
      FAKE_BUN_MODE: mode,
      QUIRKY_UNIT_FAILED_FILE_RETRY: '1',
      QUIRKY_UNIT_FAILED_FILE_RETRY_ATTEMPT: '',
      QUIRKY_UNIT_TIMING_REPORT: join(directory, 'unit-timings.json'),
      QUIRKY_SHARD_MANIFEST: manifestPath,
      QUIRKY_UNIT_FAILED_FILE_RETRY_REPORT: evidencePath,
      GITHUB_STEP_SUMMARY: summaryPath
    }
  })
  return {
    result,
    calls: existsSync(logPath)
      ? readFileSync(logPath, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
      : [],
    evidence: JSON.parse(readFileSync(evidencePath, 'utf8')),
    summary: readFileSync(summaryPath, 'utf8')
  }
}

describe('run-vitest failed-file retry', () => {
  it('retries in a second fresh process and passes only on a verified retry', () => {
    const { result, calls, evidence, summary } = fakeBunScenario('fail-then-pass')
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('Unit shard retry passed')
    expect(calls).toHaveLength(2)
    expect(calls[0].args).toContain('--shard=2/3')
    expect(calls[0].attempt).toBe('')
    expect(calls[1].args).not.toContain('--shard=2/3')
    expect(calls[1].args).toContain('--config')
    expect(calls[1].args).toContain('--maxWorkers=4')
    expect(calls[1].args).toContain('src/b.test.ts')
    expect(calls[1].args).toContain('src/c.test.ts')
    expect(calls[1].args).not.toContain('src/a.test.ts')
    // Reporter-enabling balance on, retry flag off and attempt marked, so no
    // retry/evidence state leaks into nested processes.
    expect(calls[1]).toMatchObject({ attempt: '1', balance: '1', retryFlag: '0' })
    expect(evidence).toMatchObject({
      metric: 'unit-failed-file-retry-v1',
      outcome: 'passed-on-retry',
      files: ['src/b.test.ts', 'src/c.test.ts'],
      originalExitCode: 1,
      retryExitCode: 0
    })
    expect(summary).toContain('passed-on-retry')
  })

  it('preserves the original failure and does not retry unhandled errors', () => {
    const { result, calls, evidence, summary } = fakeBunScenario('unhandled')
    expect(result.code).toBe(1)
    expect(result.stdout).toContain('Unit shard retry not attempted')
    expect(calls).toHaveLength(1)
    expect(evidence).toMatchObject({
      metric: 'unit-failed-file-retry-v1',
      outcome: 'not-retried',
      reason: 'unhandled-errors-present',
      files: [],
      originalExitCode: 1,
      retryExitCode: null
    })
    expect(summary).toContain('not-retried')
  })

  it('keeps the shard red when a successful retry process omits its report', () => {
    const { result, calls, evidence } = fakeBunScenario('missing-report')
    expect(calls).toHaveLength(2)
    expect(result.code).toBe(1)
    expect(evidence.outcome).toBe('failed-on-retry')
  })

  it('never retries a signal termination', () => {
    const { result, calls, evidence } = fakeBunScenario('signal')
    expect(result.code).toBe(1)
    expect(calls).toHaveLength(1)
    expect(evidence).toMatchObject({
      outcome: 'not-retried',
      reason: 'original-exit-code-not-1',
      retryExitCode: null
    })
  })
})
