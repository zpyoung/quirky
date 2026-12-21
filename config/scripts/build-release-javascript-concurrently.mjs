import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { appendBuildOldSpaceOption } from './node-old-space-limit.mjs'
import { resolvePnpmCliInvocation } from './pnpm-cli-invocation.mjs'
import { withRolldownThreadLimit } from './rolldown-thread-limit.mjs'

/**
 * Builds the same outputs as `build:release:javascript`, running the slow local-module companion
 * alongside the web and mobile bundles once the stock renderer it extends exists.
 */
const companionBuild = fileURLToPath(new URL('../module-lab/build.mjs', import.meta.url))
const pnpm = resolvePnpmCliInvocation()

function run(program, args, env = {}) {
  const label = args.at(-1)
  const started = performance.now()
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { stdio: 'inherit', env: { ...process.env, ...env } })
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      const seconds = ((performance.now() - started) / 1000).toFixed(1)
      console.log(`[release-javascript] ${label}: ${signal ?? `exit ${code}`}, ${seconds} s`)
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(`${label} failed with ${signal ?? `exit code ${code}`}`))
      }
    })
  })
}

const runScript = (name, env) => run(pnpm.command, [...pnpm.prefixArgs, 'run', name], env)

async function buildClients() {
  await runScript('verify:built-skills-cli')
  await runScript('build:web-from-renderer')
  await runScript('build:mobile-web')
}

await runScript('build:cli')
await runScript('build:electron-vite', { QUIRKY_SKIP_MODULE_COMPANION: '1' })
const results = await Promise.allSettled([
  run(process.execPath, [companionBuild], {
    ...withRolldownThreadLimit(process.env),
    NODE_OPTIONS: appendBuildOldSpaceOption(process.env.NODE_OPTIONS),
    NODE_ENV: 'production'
  }),
  buildClients()
])
for (const { reason } of results.filter(({ status }) => status === 'rejected')) {
  console.error(reason)
  process.exitCode = 1
}
