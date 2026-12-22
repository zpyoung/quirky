import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findExistingWorktreeSymlinkPaths, getSafeRelativePath } from './worktree-symlink-detection'

describe('getSafeRelativePath', () => {
  it('keeps colon-bearing paths', () => {
    expect(getSafeRelativePath('build:out')).toEqual({ safe: true, rel: 'build:out' })
    expect(getSafeRelativePath('logs/2026-08-31T10:00.txt')).toEqual({
      safe: true,
      rel: 'logs/2026-08-31T10:00.txt'
    })
  })

  it('strips leading separators and keeps the remainder relative', () => {
    expect(getSafeRelativePath('node_modules')).toEqual({ safe: true, rel: 'node_modules' })
    expect(getSafeRelativePath('  .env  ')).toEqual({ safe: true, rel: '.env' })
    expect(getSafeRelativePath('/.env')).toEqual({ safe: true, rel: '.env' })
    expect(getSafeRelativePath('//srv/share/x')).toEqual({ safe: true, rel: 'srv/share/x' })
  })

  it('still rejects empty, whitespace-only, and parent-directory entries', () => {
    expect(getSafeRelativePath('')).toEqual({ safe: false })
    expect(getSafeRelativePath('   ')).toEqual({ safe: false })
    expect(getSafeRelativePath('../secrets')).toEqual({ safe: false })
    expect(getSafeRelativePath('safe/../../escape')).toEqual({ safe: false })
    expect(getSafeRelativePath('.')).toEqual({ safe: false })
    expect(getSafeRelativePath('./')).toEqual({ safe: false })
  })

  it('returns the spelling git prints for dot-prefixed and slash-suffixed entries', () => {
    expect(getSafeRelativePath('./node_modules')).toEqual({ safe: true, rel: 'node_modules' })
    expect(getSafeRelativePath('node_modules/')).toEqual({ safe: true, rel: 'node_modules' })
    expect(getSafeRelativePath('./packages//app/./dist/')).toEqual({
      safe: true,
      rel: 'packages/app/dist'
    })
  })
})

describe('findExistingWorktreeSymlinkPaths', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'quirky-symlink-detection-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('reports only the entries that are symlinks on disk', async () => {
    writeFileSync(join(root, 'payload'), 'X=1\n')
    symlinkSync(join(root, 'payload'), join(root, 'linked'))

    await expect(
      findExistingWorktreeSymlinkPaths(root, ['./linked', 'payload', 'missing'])
    ).resolves.toEqual(['linked'])
  })
})
