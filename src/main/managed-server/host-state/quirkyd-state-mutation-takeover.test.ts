import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runProcess } from '@quirky/process-host'
import { quotePosixShell } from '../../../shared/shell-argument-quoting'
import { serializedStateMutationCommand } from './quirkyd-state-snapshot'

const SHELL = process.env.QUIRKY_TEST_POSIX_SHELL ?? '/bin/sh'

async function sh(command: string, env: NodeJS.ProcessEnv = {}): Promise<string> {
  return (
    await runProcess({ program: SHELL, args: ['-c', command], env: { ...process.env, ...env } })
  ).stdout.trim()
}

describe('state mutation lock takeover on a real shell', () => {
  let base: string
  let lock: string

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'quirkyd-state-takeover-'))
    lock = join(base, 'quirkyd-state-mutation.lock')
  })

  afterEach(() => {
    rmSync(base, { recursive: true, force: true })
  })

  const mutation = (script: string): string =>
    serializedStateMutationCommand(base, script, 0.1, null)
  const hold = (name: string): string =>
    `touch ${quotePosixShell(join(base, `entered-${name}`))}; while [ ! -e ${quotePosixShell(join(base, `finish-${name}`))} ]; do sleep 0.02; done; echo RAN-${name}`

  it.each(['group', 'pid', 'unpublished'])(
    'Two callers that both find an abandoned state lock can both take it over (%s)',
    async (record) => {
      mkdirSync(lock)
      const exited = await sh('echo $$')
      if (record !== 'unpublished') {
        writeFileSync(join(lock, 'pid'), exited)
      }
      if (record === 'group') {
        writeFileSync(join(lock, 'pgid'), exited)
      }
      const old = new Date(Date.now() - 10 * 60_000)
      utimesSync(lock, old, old)
      const bin = join(base, 'bin')
      mkdirSync(bin)
      const probe = record === 'group' ? 'cat' : 'find'
      const executable = await sh(`command -v ${probe}`)
      const sampledPath = record === 'group' ? join(lock, 'pgid') : lock
      // both callers sample the abandoned records before A wins; B resumes after A starts work
      writeFileSync(
        join(bin, probe),
        `#!/bin/sh
if [ "$1" = ${quotePosixShell(sampledPath)} ] && [ ! -e "$TEST_BASE/sampled-$CALLER" ]; then
  value=$(${quotePosixShell(executable)} "$@")
  touch "$TEST_BASE/sampled-$CALLER"
  while [ ! -e "$TEST_BASE/sampled-A" ] || [ ! -e "$TEST_BASE/sampled-B" ]; do sleep 0.02; done
  if [ "$CALLER" = B ]; then
    while [ ! -e "$TEST_BASE/entered-A" ] && [ ! -e "$TEST_BASE/finish-A" ]; do sleep 0.02; done
  fi
  printf '%s' "$value"
else
  exec ${quotePosixShell(executable)} "$@"
fi
`,
        { mode: 0o755 }
      )
      const env = { PATH: `${bin}:${process.env.PATH ?? ''}`, TEST_BASE: base }
      const a = sh(mutation(hold('A')), { ...env, CALLER: 'A' })
      const b = sh(mutation('echo RAN-B'), { ...env, CALLER: 'B' })
      try {
        await expect.poll(() => existsSync(join(base, 'entered-A'))).toBe(true)
        expect(await b).toBe('STATE_MUTATION_BUSY')
        expect(existsSync(join(lock, 'pid'))).toBe(true)
        expect(await sh(mutation('echo RAN-C'))).toBe('STATE_MUTATION_BUSY')
      } finally {
        writeFileSync(join(base, 'finish-A'), '')
        await Promise.all([a, b])
      }
      expect(existsSync(lock)).toBe(false)
    },
    15_000
  )

  it('an exiting shell leaves a replacement lock and its live holder alone', async () => {
    const a = sh(mutation(hold('A')))
    let b: Promise<string> | undefined
    try {
      await expect.poll(() => existsSync(join(base, 'entered-A'))).toBe(true)
      renameSync(lock, `${lock}.displaced`)
      b = sh(mutation(hold('B')))
      await expect.poll(() => existsSync(join(base, 'entered-B'))).toBe(true)
      const successor = readFileSync(join(lock, 'pid'), 'utf8')
      writeFileSync(join(base, 'finish-A'), '')
      expect(await a).toBe('RAN-A')
      expect(readFileSync(join(lock, 'pid'), 'utf8')).toBe(successor)
      expect(await sh(mutation('echo RAN-C'))).toBe('STATE_MUTATION_BUSY')
    } finally {
      writeFileSync(join(base, 'finish-A'), '')
      writeFileSync(join(base, 'finish-B'), '')
      await Promise.all([a, b])
    }
    expect(existsSync(lock)).toBe(false)
  }, 15_000)
})
