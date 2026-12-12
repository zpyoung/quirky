import { writeFileSync } from 'node:fs'
import { runProcessSync } from '@quirky/process-host'
import { withLocalCheckLock } from './local-check-lock.mjs'
import { describeProcessFailure } from './process-failure-message.mjs'
import { isDirectInvocation } from './script-entry-detection.mjs'
import { resolveTsrsTypecheckCommand } from './tsrs-typecheck-compiler.mjs'

const CONFIG = 'config/tsconfig.e2e.json'
const FILE_ERROR = /^.+\(\d+,\d+\): error TS\d+:/m
const CONFIG_ERROR = /^(?:.+\.json\(\d+,\d+\): )?error TS\d+:/m

export function runE2eTypecheck({ root = process.cwd(), execute = runProcessSync } = {}) {
  // Keep the baseline stable across hosts: checker count can affect diagnostics.
  const command = resolveTsrsTypecheckCommand(CONFIG, root, { checkers: 2 })
  command.args.push('--pretty', 'false')
  const result = execute({
    ...command,
    timeoutMs: null,
    maxOutputBytes: 64 * 1024 * 1024
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const diagnosticExit = result.code === 1 || result.code === 2
  // A failed config or incomplete diagnostics must not look like fixes to the ratchet.
  if (
    result.signal ||
    result.timedOut ||
    result.outputTruncated ||
    (result.code !== 0 &&
      (!diagnosticExit || !FILE_ERROR.test(output) || CONFIG_ERROR.test(output)))
  ) {
    // Raw output rides along so diagnostic collection can archive failed runs too.
    throw Object.assign(
      new Error(`tsrs ${CONFIG} failed to run: ${describeProcessFailure(result)}`),
      { output }
    )
  }
  return { code: result.code, output }
}

/**
 * Run the collector for the diagnostic workflow. Validated output — including
 * diagnostics the compiler reports with exit 1/2 — is written raw for the
 * ratchet, whose verdict (not the compiler exit code) decides the job; a
 * failed run still writes its raw output before rethrowing.
 */
export function collectE2eTypecheckOutput({
  root = process.cwd(),
  execute = runProcessSync,
  outputFile,
  writeOutput = writeFileSync
} = {}) {
  if (!outputFile) {
    throw new Error('collectE2eTypecheckOutput requires an outputFile')
  }
  try {
    const result = runE2eTypecheck({ root, execute })
    writeOutput(outputFile, result.output)
    return result
  } catch (error) {
    if (error instanceof Error && 'output' in error) {
      const { output } = error
      if (typeof output === 'string') {
        writeOutput(outputFile, output)
      }
    }
    throw error
  }
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  try {
    await withLocalCheckLock(
      () => {
        const args = process.argv.slice(2)
        if (args.length === 0) {
          const result = runE2eTypecheck()
          process.stdout.write(result.output)
          process.exitCode = result.code
          return
        }
        if (args.length !== 2 || args[0] !== '--output-file') {
          throw new Error('Usage: run-e2e-typecheck.mjs [--output-file path]')
        }
        const result = collectE2eTypecheckOutput({ outputFile: args[1] })
        process.stdout.write(result.output)
        // Collector validated the run; the ratchet step decides the job.
        process.exitCode = 0
      },
      { entrypoint: true }
    )
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
