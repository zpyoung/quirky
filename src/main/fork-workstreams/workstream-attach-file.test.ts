import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  MAX_WORKSTREAM_ATTACHMENT_BYTES,
  copyFileIntoWorkspace,
  createLocalAttachDestination,
  createProviderAttachDestination,
  type AttachFileDestination
} from './workstream-attach-file'

describe('copyFileIntoWorkspace', () => {
  let root: string
  let folder: string
  let workspace: string
  let excluded: string[]
  let destination: AttachFileDestination

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workstream-attach-'))
    folder = join(root, 'workstream')
    workspace = join(root, 'worker-checkout')
    mkdirSync(folder)
    mkdirSync(workspace)
    excluded = []
    const local = createLocalAttachDestination(workspace)
    destination = { ...local, excludeFromGit: (line) => Promise.resolve(void excluded.push(line)) }
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('copies the file to .quirky/workstream in the worker workspace and excludes that directory', async () => {
    writeFileSync(join(folder, 'rates.csv'), 'eu,0.2\n')

    const result = await copyFileIntoWorkspace({
      folderPath: folder,
      path: 'rates.csv',
      destination
    })

    expect(result.destinationPath).toBe(join(workspace, '.quirky', 'workstream', 'rates.csv'))
    expect(readFileSync(result.destinationPath, 'utf8')).toBe('eu,0.2\n')
    expect(excluded).toEqual(['/.quirky/workstream/'])
  })

  it('overwrites a copy that is already there', async () => {
    writeFileSync(join(folder, 'rates.csv'), 'v1')
    await copyFileIntoWorkspace({ folderPath: folder, path: 'rates.csv', destination })
    writeFileSync(join(folder, 'rates.csv'), 'v2')

    const result = await copyFileIntoWorkspace({
      folderPath: folder,
      path: 'rates.csv',
      destination
    })

    expect(readFileSync(result.destinationPath, 'utf8')).toBe('v2')
  })

  it('refuses a path outside the workstream folder', async () => {
    writeFileSync(join(root, 'secret.txt'), 'nope')

    await expect(
      copyFileIntoWorkspace({ folderPath: folder, path: '../secret.txt', destination })
    ).rejects.toMatchObject({ reason: 'attachment_outside_workstream' })
    await expect(
      copyFileIntoWorkspace({ folderPath: folder, path: join(root, 'secret.txt'), destination })
    ).rejects.toMatchObject({ reason: 'attachment_outside_workstream' })
  })

  it('refuses a symlink that leads out of the folder', async () => {
    writeFileSync(join(root, 'secret.txt'), 'nope')
    symlinkSync(join(root, 'secret.txt'), join(folder, 'link.txt'))

    await expect(
      copyFileIntoWorkspace({ folderPath: folder, path: 'link.txt', destination })
    ).rejects.toMatchObject({ reason: 'attachment_outside_workstream' })
  })

  it('refuses a file larger than 10 MB', async () => {
    writeFileSync(join(folder, 'big.bin'), Buffer.alloc(MAX_WORKSTREAM_ATTACHMENT_BYTES + 1))

    await expect(
      copyFileIntoWorkspace({ folderPath: folder, path: 'big.bin', destination })
    ).rejects.toMatchObject({ reason: 'attachment_too_large' })
  })

  it('reports a source that is not there', async () => {
    await expect(
      copyFileIntoWorkspace({ folderPath: folder, path: 'missing.csv', destination })
    ).rejects.toMatchObject({ reason: 'attachment_source_missing' })
  })

  it('refuses a .quirky/workstream directory that is a symlink out of the workspace', async () => {
    writeFileSync(join(folder, 'rates.csv'), 'eu,0.2\n')
    const outside = join(root, 'outside')
    mkdirSync(outside)
    mkdirSync(join(workspace, '.quirky'))
    symlinkSync(outside, join(workspace, '.quirky', 'workstream'))

    await expect(
      copyFileIntoWorkspace({ folderPath: folder, path: 'rates.csv', destination })
    ).rejects.toMatchObject({ reason: 'attachment_outside_workstream' })
    expect(existsSync(join(outside, 'rates.csv'))).toBe(false)
  })

  it('refuses a .quirky directory that is a symlink out of the workspace', async () => {
    writeFileSync(join(folder, 'rates.csv'), 'eu,0.2\n')
    const outside = join(root, 'outside')
    mkdirSync(outside)
    symlinkSync(outside, join(workspace, '.quirky'))

    await expect(
      copyFileIntoWorkspace({ folderPath: folder, path: 'rates.csv', destination })
    ).rejects.toMatchObject({ reason: 'attachment_outside_workstream' })
    expect(existsSync(join(outside, 'workstream'))).toBe(false)
  })

  it('refuses a destination file that is a symlink and leaves its target alone', async () => {
    writeFileSync(join(folder, 'rates.csv'), 'eu,0.2\n')
    const target = join(root, 'precious.txt')
    writeFileSync(target, 'keep')
    mkdirSync(join(workspace, '.quirky', 'workstream'), { recursive: true })
    symlinkSync(target, join(workspace, '.quirky', 'workstream', 'rates.csv'))

    await expect(
      copyFileIntoWorkspace({ folderPath: folder, path: 'rates.csv', destination })
    ).rejects.toMatchObject({ reason: 'attachment_outside_workstream' })
    expect(readFileSync(target, 'utf8')).toBe('keep')
  })
})

describe('SSH attachment git exclude', () => {
  const EXCLUDE_LINE = '/.quirky/workstream/'

  function fakeHost(files: Record<string, { type: 'file' | 'directory'; content?: string }>) {
    const provider: Parameters<typeof createProviderAttachDestination>[1] = {
      createDir: (path) => {
        files[path] = { type: 'directory' }
        return Promise.resolve()
      },
      writeFileBase64: () => Promise.resolve(),
      realpath: (path) => Promise.resolve(path),
      lstat: (path) => Promise.reject(new Error(`ENOENT ${path}`)),
      stat: (path) => {
        const entry = files[path]
        return entry
          ? Promise.resolve({ size: 0, type: entry.type, mtime: 0 })
          : Promise.reject(new Error(`ENOENT ${path}`))
      },
      readFile: (path) => Promise.resolve({ content: files[path]?.content ?? '', isBinary: false }),
      writeFile: (path, content) => {
        files[path] = { type: 'file', content }
        return Promise.resolve()
      }
    }
    return createProviderAttachDestination('/srv/api', provider)
  }

  it('adds the line to a checkout whose .git is a directory, once', async () => {
    const files: Parameters<typeof fakeHost>[0] = {
      '/srv/api/.git': { type: 'directory' },
      '/srv/api/.git/info/exclude': { type: 'file', content: '# local\n*.swp' }
    }
    const destination = fakeHost(files)

    await destination.excludeFromGit(EXCLUDE_LINE)
    await destination.excludeFromGit(EXCLUDE_LINE)

    expect(files['/srv/api/.git/info/exclude'].content).toBe(`# local\n*.swp\n${EXCLUDE_LINE}\n`)
  })

  it('writes to the common directory when the checkout is a linked worktree', async () => {
    const files: Parameters<typeof fakeHost>[0] = {
      '/srv/api/.git': { type: 'file', content: 'gitdir: /srv/repo/.git/worktrees/api\n' },
      '/srv/repo/.git/worktrees/api/commondir': { type: 'file', content: '../..\n' }
    }

    await fakeHost(files).excludeFromGit(EXCLUDE_LINE)

    expect(files['/srv/repo/.git/info/exclude'].content).toBe(`${EXCLUDE_LINE}\n`)
  })

  it('skips a workspace that has no git checkout', async () => {
    const files: Parameters<typeof fakeHost>[0] = {}

    await fakeHost(files).excludeFromGit(EXCLUDE_LINE)

    expect(Object.keys(files)).toEqual([])
  })
})
