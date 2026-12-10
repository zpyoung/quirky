import { runProcess } from '@quirky/process-host'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const loader = require.resolve('tsx/cjs')
const guard = fileURLToPath(new URL('./fatal-signal-listener-guard.ts', import.meta.url))

it.each(['guard-first', 'lockfile-first'])(
  'allows a fatal trap to terminate the process without losing SIGTERM cleanup (%s)',
  async (order) => {
    const result = await runProcess({
      program: process.execPath,
      args: [
        '-e',
        `require(${JSON.stringify(loader)})
        const { installFatalSignalListenerGuard } = require(${JSON.stringify(guard)})
        if (process.argv[1] === 'guard-first') installFatalSignalListenerGuard()
        require(${JSON.stringify(require.resolve('proper-lockfile'))})
        if (process.argv[1] === 'lockfile-first') installFatalSignalListenerGuard()
        require('node:fs').writeSync(1, JSON.stringify({
          trap: process.listenerCount('SIGTRAP'),
          term: process.listenerCount('SIGTERM')
        }))
        process.kill(process.pid, 'SIGTRAP')
        setTimeout(() => process.exit(0), 1000)`,
        order
      ],
      timeoutMs: 4_000
    })
    expect(result.stdout, result.stderr).toBe('{"trap":0,"term":1}')
    expect(result.signal).toBe('SIGTRAP')
  }
)
