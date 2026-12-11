import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { NEW_IPYNB_CONTENT } from '../../../shared/new-ipynb-content'
import { createLocalFile } from '../filesystem-create-path'
import { undoCreatedLocalPath } from './undo-created-path'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-undo-create-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it('removes a new notebook that still holds only the create template', async () => {
  const path = join(root, 'new.IPYNB')
  await createLocalFile(path)
  await expect(undoCreatedLocalPath(path, 'file')).resolves.toEqual({ ok: true })
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('leaves an edited notebook in place even when its byte length did not change', async () => {
  const path = join(root, 'new.ipynb')
  const edited = NEW_IPYNB_CONTENT.replace('cell-1', 'cell-2')
  await createLocalFile(path)
  await writeFile(path, edited)
  await expect(undoCreatedLocalPath(path, 'file')).resolves.toEqual({
    ok: false,
    diskConflict: 'changed'
  })
  expect(await readFile(path, 'utf8')).toBe(edited)
})

it('keeps a folder that now contains a file', async () => {
  const path = join(root, 'new')
  await mkdir(path)
  await writeFile(join(path, 'notes.txt'), 'Keep this')
  await expect(undoCreatedLocalPath(path, 'directory')).resolves.toEqual({
    ok: false,
    diskConflict: 'changed'
  })
  expect(await readFile(join(path, 'notes.txt'), 'utf8')).toBe('Keep this')
})
