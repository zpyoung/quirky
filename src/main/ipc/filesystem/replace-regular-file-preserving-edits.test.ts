import { mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  replaceRegularFilePreservingEdits,
  snapshotSingleLinkFile
} from './replace-regular-file-preserving-edits'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { force: true, recursive: true })))
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'quirky-guarded-skill-'))
  roots.push(root)
  const path = join(root, 'SKILL.md')
  await writeFile(path, 'old skill\n')
  const expected = await snapshotSingleLinkFile(path, 1024)
  return {
    path,
    expected,
    contents: 'new skill\n',
    maximumBytes: 1024,
    recoveryPrefix: '.recovery-'
  }
}

it.each([false, true])(
  'restores a same-inode edit after staging (publish guard: %s)',
  async (allowPublish) => {
    const input = await fixture()
    const editor = await open(input.path, 'r+')
    try {
      const applied = await replaceRegularFilePreservingEdits({
        ...input,
        beforePublish: async () => {
          await editor.write('user edit\n', 0)
          return allowPublish
        }
      })
      expect(applied).toEqual({ published: false })
      expect(await readFile(input.path, 'utf8')).toBe('user edit\n')
    } finally {
      await editor.close()
    }
  }
)

it('leaves a concurrently published replacement at the destination and keeps the earlier inode', async () => {
  const input = await fixture()
  const result = await replaceRegularFilePreservingEdits({
    ...input,
    beforePublish: async () => {
      await writeFile(input.path, 'alternate\n', { flag: 'wx' })
      return true
    }
  })
  expect(result.published).toBe(false)
  if (!result.recoveryDirectory) {
    throw new Error('Expected the previous version to be recoverable')
  }
  expect(await readFile(input.path, 'utf8')).toBe('alternate\n')
  expect(await readFile(join(result.recoveryDirectory, 'original'), 'utf8')).toBe('old skill\n')
})

it.each([false, true])(
  'keeps the original private when its parent was replaced (publish guard: %s)',
  async (allowPublish) => {
    const input = await fixture()
    const root = await mkdtemp(join(tmpdir(), 'quirky-guarded-parent-'))
    roots.push(root)
    const parent = dirname(input.path)
    const moved = join(root, 'moved')
    const result = await replaceRegularFilePreservingEdits({
      ...input,
      recoveryParent: root,
      beforePublish: async () => {
        await rename(parent, moved)
        await mkdir(parent)
        return allowPublish
      }
    })
    expect(result.published).toBe(false)
    if (!result.recoveryDirectory) {
      throw new Error('Expected the displaced original to be recoverable')
    }
    await expect(readFile(input.path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(result.recoveryDirectory, 'original'), 'utf8')).toBe('old skill\n')
  }
)

it('retains an editor’s original inode after a successful publication', async () => {
  const input = await fixture()
  const editor = await open(input.path, 'r+')
  try {
    const result = await replaceRegularFilePreservingEdits(input)
    expect(result.published).toBe(true)
    if (!result.recoveryDirectory) {
      throw new Error('Expected the earlier inode to be retained')
    }
    await editor.write('late edit\n', 0)
    expect(await readFile(input.path, 'utf8')).toBe('new skill\n')
    expect(await readFile(join(result.recoveryDirectory, 'original'), 'utf8')).toBe('late edit\n')
  } finally {
    await editor.close()
  }
})
