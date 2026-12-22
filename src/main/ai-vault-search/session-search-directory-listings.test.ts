import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as NodeFsPromises from 'node:fs/promises'
import { beforeEach, expect, it, vi } from 'vitest'
import { SessionSearchDirectoryListings } from './session-search-directory-listings'

const { readdir } = vi.hoisted(() => ({ readdir: vi.fn() }))

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeFsPromises>()),
  readdir
}))

beforeEach(() => {
  readdir.mockReset()
})

it('lists the entry names of a directory', async () => {
  readdir.mockResolvedValueOnce([{ name: 'one.jsonl' }])
  const listings = new SessionSearchDirectoryListings()

  const listing = await listings.namesIn('/home/me/.claude/projects')

  expect(readdir).toHaveBeenCalledWith('/home/me/.claude/projects', { withFileTypes: true })
  expect(listing).toEqual({ listed: true, names: new Set(['one.jsonl']) })
})

it('reports the code a failed read carried, so ENOENT and EACCES stay apart', async () => {
  readdir.mockRejectedValueOnce(Object.assign(new Error('permission denied'), { code: 'EACCES' }))
  const listings = new SessionSearchDirectoryListings()
  expect(await listings.namesIn('/blocked')).toEqual({
    listed: false,
    code: 'EACCES',
    message: 'permission denied'
  })
})

it('reads a directory once per pass, error or not', async () => {
  readdir.mockRejectedValue(Object.assign(new Error('gone'), { code: 'ENOENT' }))
  const listings = new SessionSearchDirectoryListings()
  await listings.namesIn('/gone')
  await listings.namesIn('/gone')
  expect(readdir).toHaveBeenCalledTimes(1)
  expect(listings.size).toBe(1)
})

it('is a real directory read when nothing is mocked out from under it', async () => {
  readdir.mockImplementation(async (path: string) => {
    const { readdir: real } = await vi.importActual<typeof NodeFsPromises>('node:fs/promises')
    return (await real(path, { withFileTypes: true })) as unknown
  })
  const root = join(tmpdir(), `ss-listings-${process.pid}`)
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'present.jsonl'), '{}')
  const listing = await new SessionSearchDirectoryListings().namesIn(root)
  expect(listing.listed && listing.names.has('present.jsonl')).toBe(true)
})
