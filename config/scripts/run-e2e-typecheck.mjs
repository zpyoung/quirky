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
    throw new Error(`tsrs ${CONFIG} failed to run: ${describeProcessFailure(result)}`)
  }
  return { code: result.code, output }
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  try {
    await withLocalCheckLock(
      () => {
        if (process.argv.length > 2) {
          throw new Error('Usage: run-e2e-typecheck.mjs')
        }
        const result = runE2eTypecheck()
        process.stdout.write(result.output)
        process.exitCode = result.code
      },
      { entrypoint: true }
    )
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
