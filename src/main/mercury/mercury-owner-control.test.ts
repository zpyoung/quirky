import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { mercuryControlCall, resolveMercuryControlEndpoint } from './mercury-owner-control'
import { probeProfileOwner } from './mercury-owner-process'

const roots: string[] = []
const servers: Server[] = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve())))
  )
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

// short folder: the control socket path must stay under the platform's sun_path limit
async function folder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'qc-'))
  roots.push(root)
  return root
}

/** A socket answering every request with `reply`, recording what it was sent. */
async function serve(path: string, reply: Record<string, unknown>, mode = 0o600) {
  const received: string[] = []
  const server = createServer((connection) => {
    connection.on('data', (chunk) => {
      received.push(String(chunk))
      connection.end(`${JSON.stringify(reply)}\n`)
    })
  })
  await new Promise<void>((resolve) => server.listen(path, resolve))
  await chmod(path, mode)
  servers.push(server)
  return received
}

describe('Mercury control endpoint trust', () => {
  it('never puts an untrusted reply error into diagnostics', async () => {
    const dir = await folder()
    await serve(join(dir, 'gateway.sock'), {
      protocol: 1,
      id: 1,
      ok: false,
      error: 'leaked-secret-1234 see /Users/someone/.hermes/.env'
    })
    const error = await mercuryControlCall(dir, 'identify', {}).catch((caught: unknown) => caught)
    expect(String(error)).toBe('Error: Mercury refused identify: refused')
  })

  it.each([
    [
      'a socket other users can reach',
      async (dir: string) => serve(join(dir, 'gateway.sock'), { ok: true }, 0o666)
    ],
    [
      'a symlinked socket',
      async (dir: string) => {
        const other = await folder()
        const received = await serve(join(other, 'real.sock'), { ok: true })
        await symlink(join(other, 'real.sock'), join(dir, 'gateway.sock'))
        return received
      }
    ],
    [
      'a pointer others can rewrite',
      async (dir: string) => {
        const other = await folder()
        const received = await serve(join(other, 'control.sock'), { ok: true })
        await writeFile(join(dir, 'gateway.sock.path'), join(other, 'control.sock'))
        await chmod(join(dir, 'gateway.sock.path'), 0o666)
        return received
      }
    ],
    [
      'a pointer into a shared folder',
      async (dir: string) => {
        const shared = join(await folder(), 'shared')
        await mkdir(shared, { mode: 0o777 })
        await chmod(shared, 0o777)
        const received = await serve(join(shared, 'control.sock'), { ok: true })
        await writeFile(join(dir, 'gateway.sock.path'), join(shared, 'control.sock'))
        return received
      }
    ],
    [
      'a pointer into a folder its group can write',
      async (dir: string) => {
        const shared = join(await folder(), 'group')
        await mkdir(shared)
        await chmod(shared, 0o775)
        const received = await serve(join(shared, 'control.sock'), { ok: true })
        await writeFile(join(dir, 'gateway.sock.path'), join(shared, 'control.sock'))
        return received
      }
    ],
    [
      'a pointer to a regular file',
      async (dir: string) => {
        const other = await folder()
        await writeFile(join(other, 'control.sock'), 'not a socket')
        await writeFile(join(dir, 'gateway.sock.path'), join(other, 'control.sock'))
        const nothing: string[] = []
        return nothing
      }
    ]
  ])('treats %s as untrusted, sends it nothing and keeps the profile in use', async (_, plant) => {
    const dir = await folder()
    const received = await plant(dir)
    expect((await resolveMercuryControlEndpoint(dir)).kind).toBe('untrusted')
    await expect(probeProfileOwner(dir)).resolves.toBe('in-use')
    expect(received).toEqual([])
  })

  it('trusts the fallback folder the owner creates with its default mode', async () => {
    const dir = await folder()
    const fallback = join(await folder(), 'hermes-gw-a1b2c3')
    await mkdir(fallback)
    await chmod(fallback, 0o755)
    await serve(join(fallback, 'control.sock'), { ok: true })
    await writeFile(join(dir, 'gateway.sock.path'), join(fallback, 'control.sock'))
    expect((await resolveMercuryControlEndpoint(dir)).kind).toBe('endpoint')
  })

  it('treats only a definite absence as free', async () => {
    const dir = await folder()
    expect(await resolveMercuryControlEndpoint(dir)).toEqual({ kind: 'absent' })
    await writeFile(join(dir, 'gateway.sock.path'), join(dir, 'gone', 'control.sock'), {
      mode: 0o600
    })
    expect(await resolveMercuryControlEndpoint(dir)).toEqual({ kind: 'absent' })
  })
})
