import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { createServer, type RequestListener } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TRAJECTORY_SCENARIOS } from '../../packages/plugin-sdk/trajectory-fixtures'
import { TrajectoryStoreStatusSchema } from '../../shared/trajectory-store-status'
import { createTrajectoryStoreOwner } from './trajectory-store-owner'

const cleanups: (() => Promise<unknown>)[] = []
let folder: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'trajectory-store-'))
})

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  await rm(folder, { recursive: true, force: true })
})

function newOwner() {
  const owner = createTrajectoryStoreOwner(folder)
  cleanups.push(() => owner.close())
  return owner
}

async function listen(handler: RequestListener): Promise<number> {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(async () => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('No port')
  }
  return address.port
}

const onPort = (port: number) =>
  ({ engine: 'trajectdb', port, program: null, dataFolder: null }) as const

it('is off and writes nothing until it is enabled', async () => {
  const owner = newOwner()

  expect(await owner.status()).toMatchObject({ state: 'disabled', reason: null })
  expect(await owner.check()).toMatchObject({ state: 'disabled' })
  expect(owner.store()).toBeNull()
  expect(await readdir(folder)).toEqual([])
})

it('stays off when the saved settings are unreadable', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await writeFile(join(folder, 'settings.json'), '{"engine":"from-a-newer-version"}')

  expect(await newOwner().check()).toMatchObject({ state: 'disabled' })
})

it('writes, reads and purges with the memory engine, and keeps the choice after a restart', async () => {
  const owner = newOwner()
  expect(await owner.configure({ engine: 'memory' })).toMatchObject({
    state: 'ready',
    capabilities: ['scoped-read', 'scoped-purge']
  })
  const { deliveries } = TRAJECTORY_SCENARIOS[0]
  const { project, host } = deliveries[0].scope
  const store = owner.store()
  await store?.accept(deliveries)
  expect(await store?.history.read({ project, host })).toMatchObject({ status: 'page' })
  expect((await store?.purge({ project, host, run: null }))?.purged).toBeGreaterThan(0)
  expect(await store?.history.read({ project, host })).toMatchObject({ events: [] })
  await owner.close()

  expect(await newOwner().status()).toMatchObject({ state: 'ready', engine: 'memory' })
})

it('reports a port in use when nothing answers on it', async () => {
  const outgoing = connect(await listen(() => {}), '127.0.0.1')
  cleanups.push(async () => outgoing.destroy())
  await once(outgoing, 'connect')
  const program = join(folder, 'trajectdb-program')
  await writeFile(program, "#!/bin/sh\necho 'trajectdb 1.13.2'\n", { mode: 0o755 })
  const owner = newOwner()
  await owner.configure({ ...onPort(outgoing.localPort ?? 0), program })

  expect(await owner.check()).toMatchObject({ state: 'unavailable', reason: 'port_conflict' })
})

it('connects to nothing after it is closed', async () => {
  const requests: unknown[] = []
  const port = await listen((request, response) => {
    requests.push(request.url)
    response.end('another program')
  })
  const owner = newOwner()
  await owner.close()
  await owner.configure(onPort(port))

  expect(await owner.check()).toMatchObject({ state: 'disabled' })
  expect(requests).toEqual([])
})

it('answers status at once while a port never answers', async () => {
  const port = await listen(() => {})
  const owner = newOwner()
  await owner.configure(onPort(port))

  expect(await owner.status()).toMatchObject({ state: 'connecting' })
  expect(owner.store()).toBeNull()
  expect(await owner.check()).toMatchObject({ state: 'unavailable', reason: 'request_timeout' })
})

it('stops a check when the store is disabled', async () => {
  const port = await listen(() => {})
  const owner = newOwner()
  await owner.configure(onPort(port))

  expect(await owner.configure({ engine: 'none' })).toMatchObject({ state: 'disabled' })
  expect(await owner.status()).toMatchObject({ state: 'disabled' })
})

it('sends no key to a program that is not the supported TrajectDB', async () => {
  const keys: unknown[] = []
  const port = await listen((request, response) => {
    keys.push(request.headers.authorization)
    response.end(
      request.url === '/metrics'
        ? 'trajectdb_build_info{version="1.0.0"} 1'
        : '{"engine":"trajectdb"}'
    )
  })
  const owner = newOwner()
  await owner.configure(onPort(port))

  expect(await owner.check()).toMatchObject({
    state: 'incompatible',
    reason: 'version_unsupported',
    version: '1.0.0'
  })
  expect(new Set(keys)).toEqual(new Set([undefined]))
})

it('keeps the port, folder and key in private files and out of status', async () => {
  const port = await listen((_request, response) => response.end('another program'))
  const owner = newOwner()
  await owner.configure(onPort(port))
  const status = await owner.check()

  expect(status).toMatchObject({ state: 'unavailable', reason: 'port_conflict' })
  expect(Object.keys(status).toSorted()).toEqual(
    Object.keys(TrajectoryStoreStatusSchema.shape).toSorted()
  )
  for (const file of ['settings.json', 'trajectdb/api-keys']) {
    expect((await stat(join(folder, file))).mode & 0o777).toBe(0o600)
  }
})
