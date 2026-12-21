import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { appendBuildOldSpaceOption } from './node-old-space-limit.mjs'
import { resolvePnpmCliInvocation } from './pnpm-cli-invocation.mjs'
import { withRolldownThreadLimit } from './rolldown-thread-limit.mjs'

/**
 * Builds the same outputs as `build:release:javascript`, with the slow local-module companion and
 * the independent mobile bundle alongside the others. The companion writes nothing beside the
 * stock renderer until that build ends.
 */
const companionBuild = fileURLToPath(new URL('../module-lab/build.mjs', import.meta.url))
const pnpm = resolvePnpmCliInvocation()

function start(label, program, args, { env = {}, stdio = 'inherit' } = {}) {
  const started = performance.now()
  const child = spawn(program, args, { stdio, env: { ...process.env, ...env } })
  const done = new Promise((resolve, reject) => {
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
  return { child, done }
}

const runScript = (name, env) =>
  start(name, pnpm.command, [...pnpm.prefixArgs, 'run', name], { env }).done

async function buildStock(companion) {
  try {
    await runScript('build:cli')
    await runScript('build:electron-vite', { QUIRKY_SKIP_MODULE_COMPANION: '1' })
  } catch (error) {
    companion.kill()
    throw error
  }
  if (companion.connected) {
    companion.send('renderer-ready')
  }
  await runScript('verify:built-skills-cli')
  await runScript('build:web-from-renderer')
}

const companion = start(
  'module companion',
  process.execPath,
  [companionBuild, '--await-renderer'],
  {
    env: {
      ...withRolldownThreadLimit(process.env),
      NODE_OPTIONS: appendBuildOldSpaceOption(process.env.NODE_OPTIONS),
      NODE_ENV: 'production'
    },
    stdio: ['inherit', 'inherit', 'inherit', 'ipc']
  }
)
const results = await Promise.allSettled([
  companion.done,
  buildStock(companion.child),
  runScript('build:mobile-web')
])
for (const { reason } of results.filter(({ status }) => status === 'rejected')) {
  console.error(reason)
  process.exitCode = 1
}
