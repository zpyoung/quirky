import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { expect, it, onTestFinished } from 'vitest'
import { piDurableWorkerCommand } from './durable-worker-launch'

// Without the marker the desktop's own executable would open a second Quirky instead of the worker.
it('runs the worker in Node mode after the supervisor has taken the marker out', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'pi-durable-command-'))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  const worker = join(folder, 'worker.mjs')
  writeFileSync(
    worker,
    'console.log(JSON.stringify([process.env.ELECTRON_RUN_AS_NODE, ...process.argv.slice(2)]))'
  )
  const { stdout } = await runProcess({
    ...piDurableWorkerCommand(worker, ['session', 'a folder']),
    cwd: folder,
    env: { PATH: '/usr/bin:/bin' },
    timeoutMs: 20_000
  })
  expect(JSON.parse(stdout)).toEqual(['1', 'session', 'a folder'])
})
