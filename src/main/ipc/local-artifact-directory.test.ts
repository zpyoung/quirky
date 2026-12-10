import { mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ensureLocalArtifactDirectory,
  listLocalArtifacts,
  resolveLocalArtifact,
  trashLocalArtifacts
} from './local-artifact-directory'

let workspace: string
let root: string
let trash: string

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'quirky-local-artifacts-'))
  root = join(workspace, 'artifacts')
  trash = join(workspace, 'trash')
  await mkdir(trash)
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function moveToTrash(path: string): Promise<void> {
  await rename(path, join(trash, path.slice(root.length + 1)))
}

describe('local artifact directory', () => {
  it('lists published documents and bundle metadata without following aliases or traversing a bundle', async () => {
    expect(await listLocalArtifacts(root)).toEqual({ status: 'ok', artifacts: [] })
    await ensureLocalArtifactDirectory(root)
    await writeFile(join(root, 'notes.md'), 'notes')
    await writeFile(join(workspace, 'private.html'), 'not an artifact')
    await symlink(join(workspace, 'private.html'), join(root, 'linked.html'))
    await writeFile(join(root, '.hidden.md'), 'hidden')
    await mkdir(join(root, 'mock.artifact'))
    await writeFile(join(root, 'mock.artifact', 'index.html'), 'mock')
    await writeFile(join(root, 'mock.artifact', 'support.css'), 'body {}')
    await writeFile(
      join(root, 'mock.artifact', 'artifact.json'),
      JSON.stringify({ file: 'index.html', type: 'mock', expiresAt: '2026-12-20T00:00:00Z' })
    )
    await mkdir(join(root, 'traversal.artifact'))
    await writeFile(
      join(root, 'traversal.artifact', 'artifact.json'),
      JSON.stringify({ file: '../../private.html' })
    )
    await mkdir(join(root, 'linked-payload.artifact'))
    await writeFile(
      join(root, 'linked-payload.artifact', 'artifact.json'),
      JSON.stringify({ file: 'index.html' })
    )
    await symlink(
      join(workspace, 'private.html'),
      join(root, 'linked-payload.artifact', 'index.html')
    )

    const listing = await listLocalArtifacts(root)
    if (listing.status !== 'ok') {
      throw new Error('could not list temp artifacts')
    }
    expect(listing.artifacts.toSorted((a, b) => a.name.localeCompare(b.name))).toMatchObject([
      { name: 'index.html', type: 'mock', expiresAt: Date.UTC(2026, 11, 20), size: 4 },
      { name: 'notes.md', type: 'Markdown', expiresAt: null, size: 5 }
    ])
    const bundle = listing.artifacts.find((artifact) => artifact.entry === 'mock.artifact')
    expect(await resolveLocalArtifact(root, bundle)).toMatchObject({
      path: join(root, 'mock.artifact', 'index.html')
    })
    expect(await trashLocalArtifacts(root, [bundle], moveToTrash)).toEqual({
      deleted: 1,
      failure: null
    })
    expect(await readFile(join(trash, 'mock.artifact', 'support.css'), 'utf8')).toBe('body {}')
    expect(await readFile(join(workspace, 'private.html'), 'utf8')).toBe('not an artifact')
  })

  it('stops a confirmed batch before deleting a replaced file or subsequent items', async () => {
    await ensureLocalArtifactDirectory(root)
    for (const name of ['first.html', 'second.html', 'third.html']) {
      await writeFile(join(root, name), name)
    }
    const listing = await listLocalArtifacts(root)
    if (listing.status !== 'ok') {
      throw new Error('could not list temp artifacts')
    }
    const batch = listing.artifacts.toSorted((a, b) => a.name.localeCompare(b.name))
    await rename(join(root, 'second.html'), join(workspace, 'original.html'))
    await writeFile(join(root, 'second.html'), 'replacement')

    expect(await trashLocalArtifacts(root, batch, moveToTrash)).toEqual({
      deleted: 1,
      failure: 'changed'
    })
    expect(await readdir(trash)).toEqual(['first.html'])
    expect(await readFile(join(root, 'second.html'), 'utf8')).toBe('replacement')
    expect(await readFile(join(root, 'third.html'), 'utf8')).toBe('third.html')
    expect(
      await trashLocalArtifacts(
        root,
        [{ entry: '../original.html', revision: batch[1].revision }],
        moveToTrash
      )
    ).toEqual({ deleted: 0, failure: 'changed' })
    expect(await readFile(join(workspace, 'original.html'), 'utf8')).toBe('second.html')
  })

  it('does not treat a linked artifact root as the profile directory', async () => {
    await writeFile(join(trash, 'outside.html'), 'outside')
    await symlink(trash, root)
    await expect(listLocalArtifacts(root)).rejects.toThrow('not a directory')
    await expect(ensureLocalArtifactDirectory(root)).rejects.toThrow('not a directory')
    expect(await readFile(join(trash, 'outside.html'), 'utf8')).toBe('outside')
  })
})
