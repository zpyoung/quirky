import { chmod, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { importOneSource } from './filesystem-import-local'

let root = ''
let project = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-import-nesting-'))
  project = join(root, 'project')
  await mkdir(join(project, 'sub'), { recursive: true })
  await writeFile(join(project, 'readme.md'), 'hello')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('importOneSource into the dropped folder', () => {
  it.each([
    ['its own subfolder', () => join(project, 'sub')],
    ['itself', () => project]
  ])('refuses a folder dropped onto %s', async (_label, destDir) => {
    const before = await readdir(destDir())

    const result = await importOneSource(project, destDir(), new Set())

    expect(result).toMatchObject({
      status: 'failed',
      reason: expect.stringContaining('subdirectory of self')
    })
    expect(await readdir(destDir())).toEqual(before)
  })

  it('refuses a destination reached through a link to the dropped folder', async () => {
    const link = join(root, 'link')
    await symlink(project, link, 'dir')

    const result = await importOneSource(project, join(link, 'sub'), new Set())

    expect(result).toMatchObject({
      status: 'failed',
      reason: expect.stringContaining('subdirectory of self')
    })
    expect(await readdir(join(project, 'sub'))).toEqual([])
  })

  it('still imports a folder dropped onto its parent as a renamed copy', async () => {
    const result = await importOneSource(project, root, new Set())

    expect(result).toMatchObject({
      status: 'imported',
      destPath: join(root, 'project copy'),
      renamed: true
    })
    expect((await readdir(join(root, 'project copy'))).sort()).toEqual(['readme.md', 'sub'])
  })
})

describe('importOneSource file permissions', () => {
  // Under the usual 022 umask, 0o775 also needs the bits a create-time mode alone would lose.
  it.each([
    ['755', 0o755],
    ['600', 0o600],
    ['775', 0o775]
  ])('keeps mode %s on a dropped file and inside a folder', async (_label, mode) => {
    const source = join(project, 'sub', 'script.sh')
    const destDir = join(root, 'workspace')
    await mkdir(destDir)
    await writeFile(source, '#!/bin/sh')
    await chmod(source, mode)

    const file = await importOneSource(source, destDir, new Set())
    const folder = await importOneSource(project, destDir, new Set())

    expect([file.status, folder.status]).toEqual(['imported', 'imported'])
    expect((await stat(join(destDir, 'script.sh'))).mode & 0o777).toBe(mode)
    expect((await stat(join(destDir, 'project', 'sub', 'script.sh'))).mode & 0o777).toBe(mode)
  })
})
