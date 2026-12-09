import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findSymlinkBelowRoot } from './filesystem-symlink-ancestor'

describe('findSymlinkBelowRoot', () => {
  let base: string

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'quirky-symlink-ancestor-'))
    await mkdir(join(base, 'outside', 'Tasks', 'sub'), { recursive: true })
    await mkdir(join(base, 'workspace', 'Documents', 'real'), { recursive: true })
    // Why junction: Windows creates it without admin rights; POSIX ignores the type.
    await symlink(
      join(base, 'outside', 'Tasks'),
      join(base, 'workspace', 'Documents', 'Tasks'),
      'junction'
    )
    await symlink(join(base, 'workspace'), join(base, 'workspace-link'), 'junction')
  })

  afterEach(async () => {
    await rm(base, { recursive: true, force: true })
  })

  it('finds a linked folder between the root and the path', async () => {
    const root = join(base, 'workspace')
    const link = join(root, 'Documents', 'Tasks')
    await expect(findSymlinkBelowRoot(root, link, 'deepest')).resolves.toBe(link)
    await expect(findSymlinkBelowRoot(root, join(link, 'sub'), 'deepest')).resolves.toBe(link)
  })

  it('ignores ordinary folders, including under a root that is itself a link', async () => {
    await expect(
      findSymlinkBelowRoot(
        join(base, 'workspace'),
        join(base, 'workspace', 'Documents', 'real'),
        'deepest'
      )
    ).resolves.toBeNull()
    const linkedRoot = join(base, 'workspace-link')
    await expect(
      findSymlinkBelowRoot(linkedRoot, join(linkedRoot, 'Documents', 'real'), 'deepest')
    ).resolves.toBeNull()
  })
})
