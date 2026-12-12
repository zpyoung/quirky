import { spawnSync } from 'node:child_process'
import { constants } from 'node:os'
import { withLocalCheckLock } from './local-check-lock.mjs'
import { resolveOxlintInvocation } from './oxlint-cli-invocation.mjs'
import { isDirectInvocation } from './script-entry-detection.mjs'

export function runOxlint(args, { root = process.cwd(), environment, timeoutMs } = {}) {
  const { command, prefixArgs, env } = resolveOxlintInvocation(
    root,
    environment ? { ...process.env, ...environment } : process.env
  )
  const result = spawnSync(command, [...prefixArgs, ...args], {
    cwd: root,
    env,
    stdio: 'inherit',
    ...(timeoutMs ? { timeout: timeoutMs, killSignal: 'SIGKILL' } : {})
  })
  if (result.error && 'code' in result.error && result.error.code === 'ETIMEDOUT') {
    const invocation = [command, ...prefixArgs, ...args].join(' ')
    const bounded =
      invocation.length > 1000
        ? `${invocation.slice(0, 700)} … ${invocation.slice(-300)}`
        : invocation
    throw new Error(`oxlint timed out after ${timeoutMs} ms: ${bounded}`)
  }
  if (result.error) {
    throw result.error
  }
  return result.status ?? (result.signal ? 128 + constants.signals[result.signal] : 1)
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  try {
    await withLocalCheckLock(
      () => {
        process.exitCode = runOxlint(process.argv.slice(2))
      },
      { entrypoint: true }
    )
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
