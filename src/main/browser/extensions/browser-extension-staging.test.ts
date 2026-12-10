import { mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { sweepAbandonedBrowserExtensionStages } from './browser-extension-staging'

it('clears old app-created stages without following other files or touching recent downloads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quirky-extension-stage-test-'))
  try {
    const staging = join(root, 'staging')
    const stale = join(staging, 'incoming-stale')
    const recent = join(staging, 'incoming-active')
    const unrelated = join(staging, 'keep-older-directory')
    const held = join(staging, `incoming-${process.pid}-held`)
    const orphan = join(staging, 'incoming-2147483647-abandoned')
    await Promise.all(
      [stale, recent, unrelated, held, orphan].map((path) => mkdir(path, { recursive: true }))
    )
    const marker = join(unrelated, 'fixture')
    await writeFile(marker, 'preserve me')
    await symlink(unrelated, join(staging, 'incoming-symlink'))
    const now = Date.now()
    const old = new Date(now - 30 * 60_000)
    await utimes(stale, old, old)
    await utimes(held, old, old)
    await utimes(unrelated, old, old)
    await sweepAbandonedBrowserExtensionStages(staging, now)
    expect((await readdir(staging)).sort()).toEqual([
      `incoming-${process.pid}-held`,
      'incoming-active',
      'incoming-symlink',
      'keep-older-directory'
    ])
    expect(await readFile(marker, 'utf8')).toBe('preserve me')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
