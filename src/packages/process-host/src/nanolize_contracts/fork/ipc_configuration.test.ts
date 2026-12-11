import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { expect, test } from 'vitest'
import { forkProcess, type ForkSpec } from '../../fork-process'

async function observeFailedFork(spec: ForkSpec) {
  const child = forkProcess(spec)
  const errors: Error[] = []
  child.on('error', (error) => errors.push(error))
  await new Promise<void>((resolve) => child.once('close', () => resolve()))

  expect(errors).toHaveLength(1)
  expect(errors[0]).toBeInstanceOf(Error)
  expect(errors[0]).toMatchObject({ code: 'ENOENT' })
  expect(child.connected).toBe(false)
  return child
}

test('preserves fork arguments and stream settings and leaves IPC disconnected after launch errors', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fork-ipc-'))
  try {
    // A missing working directory lets us observe fork setup without running a child.
    const cwd = join(directory, 'missing working directory')
    const first = await observeFailedFork({ modulePath: 'entry.cjs', cwd })
    expect(first.spawnargs).toEqual([process.execPath, ...process.execArgv, 'entry.cjs'])

    const execPath = join(directory, 'missing executable')
    const second = await observeFailedFork({
      modulePath: 'entry with spaces.cjs',
      cwd,
      execPath,
      execArgv: ['--no-warnings'],
      args: ['', 'two words', '--literal'],
      stdio: ['ignore', 'pipe', 'ignore', 'ipc']
    })
    expect(second.spawnargs).toEqual([
      execPath,
      '--no-warnings',
      'entry with spaces.cjs',
      '',
      'two words',
      '--literal'
    ])
    expect(second.stdin).toBeNull()
    expect(second.stdout).toBeInstanceOf(Readable)
    expect(second.stderr).toBeNull()

    const third = await observeFailedFork({
      modulePath: 'entry.cjs',
      cwd,
      execArgv: [],
      args: []
    })
    expect(third.spawnargs).toEqual([process.execPath, 'entry.cjs'])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

const missingIpc = 'ERR_CHILD_PROCESS_IPC_REQUIRED'

const invalidStdio: { label: string; stdio: ForkSpec['stdio']; code: string }[] = [
  { label: 'an empty array', stdio: [], code: missingIpc },
  { label: 'three pipes without IPC', stdio: ['pipe', 'pipe', 'pipe'], code: missingIpc },
  {
    label: 'two IPC slots',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc', 'ipc'],
    code: 'ERR_IPC_ONE_PIPE'
  }
]

test.each(invalidStdio)('rejects $label as stdio', ({ stdio, code }) => {
  expect(() => forkProcess({ modulePath: 'entry.cjs', stdio })).toThrow(
    expect.objectContaining({ code })
  )
})
