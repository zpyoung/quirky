import { spawnSync } from 'node:child_process'
import { constants } from 'node:os'
import { withLocalCheckLock } from './local-check-lock.mjs'
import { resolveOxlintInvocation } from './oxlint-cli-invocation.mjs'
import { isDirectInvocation } from './script-entry-detection.mjs'

export function runOxlint(args, { root = process.cwd(), environment } = {}) {
  const { command, prefixArgs, env } = resolveOxlintInvocation(
    root,
    environment ? { ...process.env, ...environment } : process.env
  )
  const result = spawnSync(command, [...prefixArgs, ...args], {
    cwd: root,
    env,
    stdio: 'inherit'
  })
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
    console.error(error.message)
    process.exitCode = 1
  }
}
