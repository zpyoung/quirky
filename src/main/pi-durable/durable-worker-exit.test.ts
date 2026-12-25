import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { provePiDurableWorkerExited } from './durable-worker-exit'

const HOUR_MS = 3_600_000
const WORKER = 'console.log(performance.timeOrigin); setInterval(() => {}, 1_000)'

/** A process that runs on, and the session folder that names it as its last worker. */
async function runningWorker(startedEarlierMs = 0) {
  const directory = mkdtempSync(join(tmpdir(), 'pi-durable-exit-'))
  const child = spawn(process.execPath, ['-e', WORKER], { stdio: ['ignore', 'pipe', 'ignore'] })
  const exited = once(child, 'exit')
  onTestFinished(async () => {
    child.kill('SIGKILL')
    await exited
    rmSync(directory, { recursive: true, force: true })
  })
  const [startedAt] = await once(child.stdout, 'data')
  writeFileSync(
    join(directory, 'worker-process.json'),
    JSON.stringify({ pid: child.pid, startedAt: Number(startedAt) - startedEarlierMs })
  )
  return { directory, child, exited }
}

it('ends a worker that outlived its host before another one starts', async () => {
  const { directory, exited } = await runningWorker()
  await expect(provePiDurableWorkerExited({ directory })).resolves.toBe(true)
  await expect(exited).resolves.toEqual([null, 'SIGTERM'])
})

it('leaves a process alone that only got the id of a worker that is gone', async () => {
  const { directory, child } = await runningWorker(HOUR_MS)
  await expect(provePiDurableWorkerExited({ directory })).resolves.toBe(true)
  expect(child.exitCode ?? child.signalCode).toBeNull()
  expect(child.kill(0)).toBe(true)
})
