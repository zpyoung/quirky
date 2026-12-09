import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ProviderOwnershipJournal } from './provider-ownership-journal'
import { spawnRelayProviderProcess } from './relay-provider-process'

describe('daemon provider process launch', () => {
  let cwd: string
  let directory: string
  let journal: ProviderOwnershipJournal

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'quirky-relay-provider-'))
    directory = join(cwd, 'provider-processes')
    journal = await ProviderOwnershipJournal.open(directory)
  })

  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true })
  })

  it('publishes private ownership before reporting the actual provider PID', async () => {
    const { managed, started } = spawnRelayProviderProcess(
      {
        command: process.execPath,
        args: ['-e', 'console.log(process.pid); process.stdin.resume()'],
        cwd,
        env: {}
      },
      journal
    )
    const chunks: Buffer[] = []
    managed.child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    const stdoutEnded = Promise.withResolvers<void>()
    managed.child.stdout.once('end', stdoutEnded.resolve)
    try {
      const result = await started
      const [record] = await readdir(directory)
      if (!record) {
        throw new Error('Provider launch returned before publishing ownership')
      }
      expect((await stat(join(directory, record))).mode & 0o777).toBe(0o600)
      expect(await managed.close()).toMatchObject({ root: 'exited' })
      await stdoutEnded.promise
      const providerPid = Number(Buffer.concat(chunks).toString().trim())
      expect(providerPid).toBeGreaterThan(1)
      expect(result).toEqual({ pid: providerPid })
      expect(providerPid).not.toBe(managed.child.pid)
    } finally {
      await managed.close()
    }
  })

  it('reports a missing provider command as a failed launch, not a running supervisor', async () => {
    const { managed, started } = spawnRelayProviderProcess(
      { command: join(cwd, 'missing-provider'), args: [], cwd, env: {} },
      journal
    )
    try {
      expect(await started).toMatchObject({ spawnError: { code: 'ENOENT' } })
    } finally {
      await managed.close()
    }
  })
})
