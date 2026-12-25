import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { runTrialProcess } from './trial-process.mjs'

const LIMITS = { cpus: 1, treeRssMiB: 512, trialSeconds: 20 }
let home

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'trace-trial-process-'))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

function runScript(source, limits = LIMITS) {
  const script = join(home, 'worker.mjs')
  writeFileSync(script, source)
  return runTrialProcess({ script, args: [], home, limits })
}

const START_CHILD = `import { spawn } from 'node:child_process'
const child = spawn('sleep', ['60'], { stdio: 'ignore' })
`

it('reports and stops a process that outlives its trial', async () => {
  const left = await runScript(`${START_CHILD}child.unref()`)
  expect(left).toMatchObject({ failure: null, leftProcesses: 1 })
  const stopped = await runScript(`${START_CHILD}child.kill()`)
  expect(stopped).toMatchObject({ failure: null, leftProcesses: 0 })
})

it('stops a trial that uses more memory than its limit', async () => {
  const { failure } = await runScript(
    `globalThis.held = Buffer.alloc(300 * 1024 * 1024, 1)
setInterval(() => {}, 1000)`,
    { ...LIMITS, treeRssMiB: 200 }
  )
  expect(failure).toBe('memory_limit')
})

it('forgets the largest memory of a process once it was read', async () => {
  const { failure } = await runScript(`import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { takePeakRss } from ${JSON.stringify(join(import.meta.dirname, 'trial-process.mjs'))}
setFlagsFromString('--expose-gc')
const collect = runInNewContext('gc')
const take = () => takePeakRss(process.pid) / 1024 / 1024
const before = take()
Buffer.alloc(200 * 1024 * 1024, 1)
collect()
const [during, after] = [take(), take()]
if (during < before + 180 || after > before + 100) {
  throw new Error([before, during, after].join())
}`)
  expect(failure).toBeNull()
})

it('gives a trial none of the caller environment', async () => {
  const { failure } = await runScript(
    `const extra = Object.keys(process.env).filter((name) => !['HOME', 'TMPDIR', 'PATH', 'TZ'].includes(name))
if (extra.length > 0) throw new Error(extra.join())`
  )
  expect(failure).toBeNull()
})
