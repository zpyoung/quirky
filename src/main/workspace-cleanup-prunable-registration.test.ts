import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getCleanupPrunableRegistrationHead } from './workspace-cleanup-prunable-registration'

it('proves only a missing unlocked registration and stops if its folder returns', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'quirky-cleanup-missing-'))
  try {
    const path = join(directory, 'checkout')
    const row = { path, prunable: true, head: 'the-current-head', isMainWorktree: false }
    await expect(
      getCleanupPrunableRegistrationHead({ ...row, locked: true })
    ).resolves.toBeUndefined()
    await expect(getCleanupPrunableRegistrationHead(row)).resolves.toBe(row.head)

    await mkdir(path)
    await expect(getCleanupPrunableRegistrationHead(row)).resolves.toBeUndefined()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
