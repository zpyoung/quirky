import { appendFileSync, readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { runProcessSync } from '@quirky/process-host'
import { writeAssignment } from './ci-shard-assignment.mjs'
import {
  buildRetryArgs,
  FAILED_FILE_RETRY_ENV,
  FAILED_FILE_RETRY_ATTEMPT_ENV,
  FAILED_FILE_RETRY_METRIC,
  failedFileRetryEnabled,
  formatRetrySummary,
  planFailedFileRetry,
  verifyRetryTiming
} from './ci-unit-failed-retry.mjs'

const root = resolve(import.meta.dirname, '../..')
const timingReport = process.env.QUIRKY_UNIT_TIMING_REPORT ?? 'ci-shards/unit-timings.json'
const assignmentReport = process.env.QUIRKY_SHARD_MANIFEST ?? 'ci-shards/unit-assignment.json'
const retryReport =
  process.env.QUIRKY_UNIT_FAILED_FILE_RETRY_REPORT ?? 'ci-shards/unit-failed-retry.json'
const retryEnabled = failedFileRetryEnabled()
const retryTiming = 'ci-shards/unit-retry-timings.json'

function readJson(path) {
  try {
    return JSON.parse(readFileSync(resolve(root, path), 'utf8'))
  } catch {
    return undefined
  }
}

function runVitest(args, envOverrides = {}) {
  try {
    const result = runProcessSync({
      program: 'bun',
      args: ['--bun', resolve(root, 'node_modules/vitest/vitest.mjs'), ...args],
      cwd: root,
      env: {
        ...process.env,
        QUIRKY_BACKGROUND_LAUNCH: '1',
        QUIRKY_TEST_NODE_EXECUTABLE: process.execPath,
        QUIRKY_TEST_NODE_VERSION: process.versions.node,
        ...envOverrides
      },
      stdio: 'inherit',
      timeoutMs: null
    })
    return { code: result.code ?? 1, rawCode: result.code, startFailed: false }
  } catch (error) {
    console.error('Could not start Vitest. Install the Bun version in config/.bun-version.', error)
    return { code: 1, rawCode: undefined, startFailed: true }
  }
}

// Evidence writes warn on failure but never change the verdict.
function recordEvidence(evidence) {
  try {
    writeAssignment(resolve(root, retryReport), {
      metric: FAILED_FILE_RETRY_METRIC,
      ...evidence
    })
  } catch (error) {
    console.error(`::warning::Could not write unit retry evidence: ${error}`)
  }
  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (summaryPath) {
    try {
      appendFileSync(summaryPath, formatRetrySummary(evidence))
    } catch (error) {
      console.error(`::warning::Could not write unit retry summary: ${error}`)
    }
  }
}

const args = process.argv.slice(2)
if (retryEnabled) {
  // Drop any stale timing report so only this run's evidence can be read.
  rmSync(resolve(root, timingReport), { force: true })
}
const first = runVitest(args, { [FAILED_FILE_RETRY_ENV]: '0' })
let exitCode = first.code

if (first.code !== 0 && retryEnabled) {
  const timing = readJson(timingReport)
  const plan =
    first.rawCode === 1
      ? planFailedFileRetry({ timing, assignment: readJson(assignmentReport) })
      : {
          retryable: false,
          reason: first.startFailed ? 'vitest-start-failed' : 'original-exit-code-not-1',
          files: []
        }
  // Contract failures must not be converted to passes by the ordinary flaky-file retry.
  if (plan.retryable && process.env.UNIT_PLAN_ARTIFACT_ID) {
    const contracts = readJson('ci-shards/unit-selection.json')?.workflowContracts
    if (contracts?.some((file) => plan.files.includes(file))) {
      plan.retryable = false
      plan.reason = 'required-workflow-contract-failed'
    }
  }
  if (!plan.retryable) {
    console.log(
      `::warning title=Unit shard retry not attempted::No failed-file retry (${plan.reason}); the original failure is preserved.`
    )
    recordEvidence({
      outcome: 'not-retried',
      reason: plan.reason,
      shard: timing?.shard ?? null,
      files: plan.files,
      originalExitCode: first.code,
      retryExitCode: null
    })
  } else {
    console.log(
      `::warning title=Unit shard retry::Retrying ${plan.files.length} failed file(s) once in a fresh process: ${plan.files.join(', ')}`
    )
    rmSync(resolve(root, retryTiming), { force: true })
    const retry = runVitest(buildRetryArgs(args, plan.files), {
      [FAILED_FILE_RETRY_ENV]: '0',
      QUIRKY_BALANCE_UNIT_SHARDS: '1',
      [FAILED_FILE_RETRY_ATTEMPT_ENV]: '1',
      QUIRKY_UNIT_TIMING_REPORT: retryTiming,
      QUIRKY_SHARD_MANIFEST: 'ci-shards/unit-retry-assignment.json',
      QUIRKY_UNIT_PHASE_REPORT: ''
    })
    const verification =
      retry.code === 0 && !retry.startFailed
        ? verifyRetryTiming({ timing: readJson(retryTiming), files: plan.files })
        : {
            passed: false,
            reason: retry.startFailed ? 'retry-process-start-failed' : 'retry-exit-nonzero'
          }
    console.log(
      verification.passed
        ? '::warning title=Unit shard retry passed::Every failed file passed on its fresh-process retry; see the shard artifact for evidence.'
        : `::error title=Unit shard retry failed::${verification.reason}; the shard failure is preserved.`
    )
    recordEvidence({
      outcome: verification.passed ? 'passed-on-retry' : 'failed-on-retry',
      reason: verification.reason,
      shard: timing?.shard ?? null,
      files: plan.files,
      originalExitCode: first.code,
      retryExitCode: retry.code
    })
    if (verification.passed) {
      exitCode = 0
    }
  }
}

process.exitCode = exitCode
