import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { runProcess, runProcessSync, spawnProcess } from '../../run-process'

test('an already aborted run reports cancellation before attempting to launch', async () => {
  let terminations = 0
  const spec = {
    program: '',
    onChildTerminated: () => {
      terminations += 1
    }
  }

  const result = await runProcess({ ...spec, signal: AbortSignal.abort() })
  expect(result).toEqual({ code: null, signal: null, stdout: '', stderr: '', timedOut: false })
  expect(terminations).toBe(1)

  await expect(runProcess(spec)).rejects.toHaveProperty('code', 'ERR_INVALID_ARG_VALUE')
  expect(terminations).toBe(2)
})

test('synchronous execution rejects an empty program', () => {
  expect(() => runProcessSync({ program: '' })).toThrow(
    expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' })
  )
})

test('a missing executable produces a launch error on all three interfaces', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'process-host-launch-'))
  try {
    const program = join(directory, 'absent.exe')
    const child = spawnProcess({ program, stdio: 'ignore' })
    const [error] = await once(child, 'error')
    expect(error).toHaveProperty('code', 'ENOENT')

    let terminations = 0
    await expect(
      runProcess({
        program,
        onChildTerminated: () => {
          terminations += 1
        }
      })
    ).rejects.toHaveProperty('code', 'ENOENT')
    expect(terminations).toBe(1)

    expect(() => runProcessSync({ program })).toThrow(expect.objectContaining({ code: 'ENOENT' }))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
