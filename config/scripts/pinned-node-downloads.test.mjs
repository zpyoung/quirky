import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  copyPinnedNodeExecutable,
  ensurePinnedNodeExecutable,
  fetchPinnedFile,
  preparePinnedNodeDir
} from './pinned-node-downloads.mjs'

const directories = []
afterEach(() => {
  vi.unstubAllGlobals()
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'pinned-node-copy-'))
  directories.push(directory)
  const source = join(directory, 'host-node')
  const destination = join(directory, 'cache', 'bin', 'node')
  const bytes = Buffer.from('pinned executable bytes')
  writeFileSync(source, bytes, { mode: 0o600 })
  return { source, destination, bytes, hash: createHash('sha256').update(bytes).digest('hex') }
}

it('copies only the exact pinned executable and makes the cached copy runnable on POSIX', async () => {
  const { source, destination, bytes, hash } = fixture()
  expect(await copyPinnedNodeExecutable(source, destination, hash)).toBe(true)
  expect(readFileSync(destination)).toEqual(bytes)
  if (process.platform !== 'win32') {
    expect(statSync(destination).mode & 0o777).toBe(0o755)
  }
})

it('falls back when the host executable differs from the pin without staging it', async () => {
  const { source, destination } = fixture()
  expect(await copyPinnedNodeExecutable(source, destination, '0'.repeat(64))).toBe(false)
  expect(existsSync(destination)).toBe(false)
})

it.each(['darwin-x64', 'darwin-ppc64'])('does not stage Node for %s', async (target) => {
  const { destination } = fixture()
  const workDir = `${destination}-headers`
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  await expect(ensurePinnedNodeExecutable({ target, cacheDir: destination })).rejects.toThrow(
    `The Node runtime pin has no asset for ${target}`
  )
  await expect(preparePinnedNodeDir({ target, workDir, cacheDir: destination })).rejects.toThrow(
    `The Node runtime pin has no asset for ${target}`
  )
  expect(existsSync(destination)).toBe(false)
  expect(existsSync(workDir)).toBe(false)
  expect(fetcher).not.toHaveBeenCalled()
})

it('falls back when the candidate executable is unavailable', async () => {
  const { source, destination, hash } = fixture()
  rmSync(source)
  expect(await copyPinnedNodeExecutable(source, destination, hash)).toBe(false)
  expect(existsSync(destination)).toBe(false)
})

it('falls back when the candidate cannot be read as an executable file', async () => {
  const { source, destination, hash } = fixture()
  rmSync(source)
  mkdirSync(source)
  expect(await copyPinnedNodeExecutable(source, destination, hash)).toBe(false)
  expect(existsSync(destination)).toBe(false)
})

it('retries a connection timeout and installs only the hash-verified download', async () => {
  const { destination, bytes, hash } = fixture()
  const cause = Object.assign(new Error('connection timeout'), { code: 'UND_ERR_CONNECT_TIMEOUT' })
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockRejectedValueOnce(new TypeError('fetch failed', { cause }))
      .mockResolvedValueOnce(new Response(bytes))
  )
  await expect(
    fetchPinnedFile({ url: 'https://example.test/node', destination, sha256: hash })
  ).resolves.toBe(destination)
  expect(readFileSync(destination)).toEqual(bytes)
})

it('leaves the cache empty when the retry does not match the pin', async () => {
  const { destination, hash } = fixture()
  const cause = Object.assign(new Error('connection timeout'), { code: 'UND_ERR_CONNECT_TIMEOUT' })
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockRejectedValueOnce(new TypeError('fetch failed', { cause }))
      .mockResolvedValueOnce(new Response('wrong download'))
  )
  await expect(
    fetchPinnedFile({ url: 'https://example.test/node', destination, sha256: hash })
  ).rejects.toThrow('but the Node runtime pin expects')
  expect(existsSync(destination)).toBe(false)
})
