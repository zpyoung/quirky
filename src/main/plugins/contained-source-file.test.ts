import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  isSameContainedSource,
  readContainedSource,
  sourceDirectoryCheck
} from './contained-source-file'

let directory: string
let root: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'quirky-contained-'))
  root = join(directory, 'root')
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'src/a.ts'), 'first\n')
})
afterEach(() => rm(directory, { recursive: true, force: true }))

const read = (path: string) =>
  readContainedSource(root, path, sourceDirectoryCheck(root), new AbortController().signal)

it.each([
  ['an edited file', () => writeFile(join(root, 'src/a.ts'), 'edited to another length\n')],
  [
    'a folder swapped for a link to the same file',
    async () => {
      await rename(join(root, 'src'), join(directory, 'moved'))
      await symlink(join(directory, 'moved'), join(root, 'src'))
    }
  ]
])('notices %s after reading it', async (_name, change) => {
  const file = await read('src/a.ts')
  if (file.kind !== 'file') {
    throw new Error(file.kind)
  }
  const same = () =>
    isSameContainedSource(root, 'src/a.ts', file.signature, sourceDirectoryCheck(root))
  expect(await same()).toBe(true)
  await change()
  expect(await same()).toBe(false)
})

it('refuses links and folders and tells a missing file apart', async () => {
  await symlink(join(root, 'src/a.ts'), join(root, 'link.ts'))
  await symlink(join(root, 'src'), join(root, 'linked'))
  expect(await read('link.ts')).toEqual({ kind: 'link' })
  expect(await read('linked/a.ts')).toEqual({ kind: 'link' })
  expect(await read('src')).toEqual({ kind: 'unsupported' })
  expect(await read('src/missing.ts')).toEqual({ kind: 'absent' })
})
