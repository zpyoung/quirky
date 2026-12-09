import { mkdir, mkdtemp, readdir, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { reclaimRuntimeReleases } from './managed-runtime-release'

it('removes every release and leftover but the kept one', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quirky-runtime-reclaim-'))
  await Promise.all(['1.0', '0.9', '.download-1-left'].map((name) => mkdir(join(root, name))))
  expect(await reclaimRuntimeReleases(root, ['1.0'])).toEqual([])
  expect(await readdir(root)).toEqual(['1.0'])
  await rm(root, { recursive: true, force: true })
})

it('spares the newest other release so terminals started from it keep their binary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quirky-runtime-reclaim-'))
  await Promise.all(
    ['1.0', '0.9', '0.8', '.download-1-left'].map((name) => mkdir(join(root, name)))
  )
  await utimes(join(root, '0.8'), 1_000, 1_000)
  await utimes(join(root, '0.9'), 2_000, 2_000)
  expect(await reclaimRuntimeReleases(root, ['1.0'], 1)).toEqual([])
  expect((await readdir(root)).sort()).toEqual(['0.9', '1.0'])
  await rm(root, { recursive: true, force: true })
})
