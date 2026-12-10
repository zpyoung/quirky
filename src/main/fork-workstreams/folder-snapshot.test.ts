import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { diffSnapshots, snapshotFolder } from './folder-snapshot'

let dir = ''

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'folder-snapshot-')))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function write(rel: string, content: string): void {
  const full = join(dir, rel)
  mkdirSync(join(full, '..'), { recursive: true })
  writeFileSync(full, content)
}

describe('snapshotFolder', () => {
  it('maps relative posix paths to sha256 hex', async () => {
    write('a.txt', 'hello')
    write('src/deep/b.txt', 'world')

    const snapshot = await snapshotFolder(dir)

    expect([...snapshot.keys()].sort()).toEqual(['a.txt', 'src/deep/b.txt'])
    expect(snapshot.get('a.txt')).toBe(
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'
    )
  })

  it('skips node_modules and .git directories', async () => {
    write('kept.txt', 'x')
    write('node_modules/pkg/index.js', 'x')
    write('packages/inner/node_modules/dep.js', 'x')
    write('.git/HEAD', 'ref')

    expect([...(await snapshotFolder(dir)).keys()]).toEqual(['kept.txt'])
  })

  it('hashes a symlink by its target path and does not follow it', async () => {
    write('real.txt', 'content')
    symlinkSync('real.txt', join(dir, 'link.txt'))
    symlinkSync('missing-target', join(dir, 'broken.txt'))

    const first = await snapshotFolder(dir)
    write('real.txt', 'changed content')
    const second = await snapshotFolder(dir)

    expect(first.get('link.txt')).toBe(second.get('link.txt'))
    expect(first.get('link.txt')).not.toBe(first.get('real.txt'))
    expect(first.get('broken.txt')).toMatch(/^[0-9a-f]{64}$/)
    expect(diffSnapshots(first, second)).toEqual(['real.txt'])
  })

  it.skipIf(process.getuid?.() === 0)('records an unreadable file as unreadable', async () => {
    write('secret.txt', 'x')
    write('ok.txt', 'y')
    chmodSync(join(dir, 'secret.txt'), 0o000)

    const snapshot = await snapshotFolder(dir)

    expect(snapshot.get('secret.txt')).toBe('unreadable')
    expect(snapshot.get('ok.txt')).toMatch(/^[0-9a-f]{64}$/)
  })

  it.skipIf(process.getuid?.() === 0)(
    'records an unreadable file over the size limit as unreadable',
    async () => {
      write('big.bin', '')
      truncateSync(join(dir, 'big.bin'), 50 * 1024 * 1024 + 1)
      chmodSync(join(dir, 'big.bin'), 0o000)

      const snapshot = await snapshotFolder(dir)

      expect(snapshot.get('big.bin')).toBe('unreadable')
    }
  )

  describe('top-level .gitignore subset: name, trailing-slash directory, leading-slash anchor, star, double-star, negation, comment', () => {
    beforeEach(() => {
      write(
        '.gitignore',
        [
          '# comment',
          '',
          '*.log',
          'dist/',
          '/rootonly.txt',
          'docs/**/*.tmp',
          'build-*',
          '!keep.log'
        ].join('\n')
      )
      write('app.log', 'x')
      write('keep.log', 'x')
      write('nested/app.log', 'x')
      write('dist/bundle.js', 'x')
      write('nested/dist/bundle.js', 'x')
      write('rootonly.txt', 'x')
      write('nested/rootonly.txt', 'x')
      write('docs/a/b/scratch.tmp', 'x')
      write('docs/a/b/real.md', 'x')
      write('build-output', 'x')
      write('src/main.ts', 'x')
    })

    it('omits ignored paths and keeps everything else', async () => {
      expect([...(await snapshotFolder(dir)).keys()].sort()).toEqual([
        '.gitignore',
        'docs/a/b/real.md',
        'keep.log',
        'nested/rootonly.txt',
        'src/main.ts'
      ])
    })
  })
})

describe('diffSnapshots', () => {
  it('reports added, removed and changed paths sorted', async () => {
    write('same.txt', 'same')
    write('changed.txt', 'v1')
    write('removed.txt', 'bye')
    const before = await snapshotFolder(dir)

    write('changed.txt', 'v2')
    rmSync(join(dir, 'removed.txt'))
    write('added.txt', 'hi')
    const after = await snapshotFolder(dir)

    expect(diffSnapshots(before, after)).toEqual(['added.txt', 'changed.txt', 'removed.txt'])
  })

  it('returns nothing when snapshots are identical', async () => {
    write('a.txt', 'a')

    expect(diffSnapshots(await snapshotFolder(dir), await snapshotFolder(dir))).toEqual([])
  })

  it('ignores edits under node_modules', async () => {
    write('a.txt', 'a')
    write('node_modules/x.js', '1')
    const before = await snapshotFolder(dir)

    write('node_modules/x.js', '2')

    expect(diffSnapshots(before, await snapshotFolder(dir))).toEqual([])
  })

  it('treats a path that is unreadable in either snapshot as changed, even when both match', () => {
    const before = new Map([['a.txt', 'unreadable']])
    const after = new Map([['a.txt', 'unreadable']])

    expect(diffSnapshots(before, after)).toEqual(['a.txt'])
  })
})
