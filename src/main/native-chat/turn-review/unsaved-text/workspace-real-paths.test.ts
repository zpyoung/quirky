import type * as FsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { realLocation } from './workspace-real-paths'

// Bun on Linux drops `link/..` from the text before it follows the link, so imitate that everywhere.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const { normalize } = await import('node:path')
  return { ...actual, realpath: (path: string) => actual.realpath(normalize(path)) }
})

let base: string

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'quirky-real-location-')))
  await mkdir(join(base, 'root'))
  await mkdir(join(base, 'outside/deep'), { recursive: true })
  await symlink(join(base, 'outside/deep'), join(base, 'root/alias'))
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

it("follows a link before the '..' after it", async () => {
  await symlink('alias/../gone.ts', join(base, 'root/dangling.ts'))
  await writeFile(join(base, 'outside/there.ts'), 'x')

  expect(await realLocation(join(base, 'root/dangling.ts'))).toBe(join(base, 'outside/gone.ts'))
  expect(await realLocation(`${base}/root/alias/../there.ts`)).toBe(join(base, 'outside/there.ts'))
})

it("shows no location for a '..' after a missing folder or a file", async () => {
  await writeFile(join(base, 'root/file.ts'), 'x')

  expect(await realLocation(`${base}/root/missing/../file.ts`)).toBeNull()
  expect(await realLocation(`${base}/root/file.ts/../file.ts`)).toBeNull()
})
