// The tree seeded from the user's index must be the tree a full re-hash writes. Every case runs
// both against a real repository and checks the user's index was left exactly as it was.

import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { snapshotWorkspaceTree } from '../../../git/turn-tree-snapshot'
import { writeSeededTurnTree } from './seeded-turn-tree'

const temps: string[] = []

afterEach(() => {
  for (const path of temps.splice(0)) {
    rmSync(path, { recursive: true, force: true })
  }
})

function folder(prefix: string): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  temps.push(path)
  return path
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
}

function write(cwd: string, name: string, content: string): void {
  mkdirSync(resolve(cwd, name, '..'), { recursive: true })
  writeFileSync(join(cwd, name), content)
}

function repo(files: Record<string, string> = { 'app.ts': 'one\n' }): string {
  const dir = folder('quirky-seeded-tree-')
  git(dir, 'init', '--quiet')
  git(dir, 'config', 'user.name', 'Quirky Test')
  git(dir, 'config', 'user.email', 'quirky@example.test')
  git(dir, 'config', 'commit.gpgSign', 'false')
  // a developer's own setting would otherwise convert the fixtures as they are committed
  git(dir, 'config', 'core.autocrlf', 'false')
  for (const [name, content] of Object.entries(files)) {
    write(dir, name, content)
  }
  git(dir, 'add', '-A')
  git(dir, 'commit', '--quiet', '-m', 'base')
  return dir
}

function indexState(cwd: string) {
  const index = resolve(cwd, git(cwd, 'rev-parse', '--git-path', 'index').trim())
  return existsSync(index)
    ? {
        bytes: readFileSync(index).toString('base64'),
        mtime: statSync(index, { bigint: true }).mtimeNs,
        locked: existsSync(`${index}.lock`)
      }
    : { locked: existsSync(`${index}.lock`) }
}

async function seededTree(cwd: string): Promise<string | null> {
  const [head = '', prefix = ''] = git(cwd, 'rev-parse', 'HEAD', '--show-prefix').split('\n')
  return writeSeededTurnTree({ cwd, head, folder: prefix, scratch: folder('quirky-seeded-index-') })
}

async function treeOf(cwd: string, seedIndex: boolean): Promise<string> {
  const snapshot = await snapshotWorkspaceTree(cwd, { subfolder: true, seedIndex })
  if (!('tree' in snapshot)) {
    throw new Error(`expected a tree, got ${JSON.stringify(snapshot)}`)
  }
  return snapshot.tree
}

/** The full re-hash's tree, which the seeded index was able to write too. */
async function expectSeededTreeToMatch(cwd: string): Promise<string> {
  const before = indexState(cwd)
  const seeded = await seededTree(cwd)
  const full = await treeOf(cwd, false)
  expect(seeded).toBe(full)
  expect(await treeOf(cwd, true)).toBe(full)
  expect(indexState(cwd)).toEqual(before)
  return full
}

/** The seeded index is refused, and the snapshot still matches the full re-hash. */
async function expectFullRehash(cwd: string): Promise<string> {
  const before = indexState(cwd)
  expect(await seededTree(cwd)).toBeNull()
  const full = await treeOf(cwd, false)
  expect(await treeOf(cwd, true)).toBe(full)
  expect(indexState(cwd)).toEqual(before)
  return full
}

function fileIn(cwd: string, tree: string, name: string): string | null {
  try {
    return git(cwd, 'show', `${tree}:${name}`)
  } catch {
    return null
  }
}

describe('a turn tree seeded from the user index', () => {
  it('matches for staged, unstaged, untracked, deleted, renamed and ignored files', async () => {
    const dir = repo({
      '.gitignore': '*.log\n',
      'staged.ts': 'a\n',
      'unstaged.ts': 'b\n',
      'removed.ts': 'c\n',
      'removed-staged.ts': 'd\n',
      'untracked-again.ts': 'e\n',
      'moved.ts': 'f\n'.repeat(20),
      'moved-staged.ts': 'g\n'.repeat(20),
      'Cased.ts': 'i\n',
      'mode.sh': 'h\n'
    })
    write(dir, 'staged.ts', 'a staged\n')
    write(dir, 'added-staged.ts', 'new and staged\n')
    write(dir, 'forced.log', 'ignored but staged\n')
    git(dir, 'add', 'staged.ts', 'added-staged.ts')
    git(dir, 'add', '--force', 'forced.log')
    write(dir, 'staged.ts', 'a staged then edited\n')
    write(dir, 'unstaged.ts', 'b unstaged\n')
    write(dir, 'untracked.ts', 'new\n')
    write(dir, 'noise.log', 'ignored\n')
    rmSync(join(dir, 'removed.ts'))
    git(dir, 'rm', '--quiet', 'removed-staged.ts')
    git(dir, 'rm', '--quiet', '--cached', 'untracked-again.ts')
    renameSync(join(dir, 'moved.ts'), join(dir, 'moved-to.ts'))
    git(dir, 'mv', 'moved-staged.ts', 'moved-staged-to.ts')
    chmodSync(join(dir, 'mode.sh'), 0o755)
    renameSync(join(dir, 'Cased.ts'), join(dir, 'cased.ts'))
    symlinkSync('unstaged.ts', join(dir, 'link.ts'))

    const tree = await expectSeededTreeToMatch(dir)

    expect(fileIn(dir, tree, 'staged.ts')).toBe('a staged then edited\n')
    expect(fileIn(dir, tree, 'noise.log')).toBeNull()
    expect(fileIn(dir, tree, 'removed-staged.ts')).toBeNull()
  })

  it('sees a same-size edit made within the second the index was written', async () => {
    const dir = repo({ 'racy.ts': 'aaaa\n' })
    const second = Math.floor(Date.now() / 1000) - 60
    const file = join(dir, 'racy.ts')
    utimesSync(file, second, second)
    git(dir, 'update-index', '--really-refresh')
    writeFileSync(file, 'bbbb\n')
    utimesSync(file, second, second)
    // as old as the file's time, so git can only tell by reading the file
    utimesSync(join(dir, '.git', 'index'), second, second)

    const tree = await expectSeededTreeToMatch(dir)

    expect(fileIn(dir, tree, 'racy.ts')).toBe('bbbb\n')
  })

  it('sees edits to files flagged assume-unchanged or skip-worktree', async () => {
    const dir = repo({ 'assumed.ts': 'a\n', 'skipped.ts': 'b\n', 'skipped-gone.ts': 'c\n' })
    git(dir, 'update-index', '--assume-unchanged', 'assumed.ts')
    git(dir, 'update-index', '--skip-worktree', 'skipped.ts', 'skipped-gone.ts')
    write(dir, 'assumed.ts', 'a edited\n')
    write(dir, 'skipped.ts', 'b edited\n')
    rmSync(join(dir, 'skipped-gone.ts'))

    const tree = await expectSeededTreeToMatch(dir)

    expect(fileIn(dir, tree, 'assumed.ts')).toBe('a edited\n')
    expect(fileIn(dir, tree, 'skipped.ts')).toBe('b edited\n')
    expect(fileIn(dir, tree, 'skipped-gone.ts')).toBeNull()
  })

  it('matches with an intent-to-add entry', async () => {
    const dir = repo()
    write(dir, 'intended.ts', 'later\n')
    git(dir, 'add', '--intent-to-add', 'intended.ts')

    const tree = await expectSeededTreeToMatch(dir)

    expect(fileIn(dir, tree, 'intended.ts')).toBe('later\n')
  })

  it('matches while a merge conflict is unresolved', async () => {
    const dir = repo({ 'app.ts': 'base\n', 'other.ts': 'o\n' })
    git(dir, 'checkout', '--quiet', '-b', 'side')
    write(dir, 'app.ts', 'side\n')
    git(dir, 'commit', '--quiet', '-am', 'side')
    git(dir, 'checkout', '--quiet', '-')
    write(dir, 'app.ts', 'main\n')
    git(dir, 'commit', '--quiet', '-am', 'main')
    expect(() => git(dir, 'merge', 'side')).toThrow()

    const tree = await expectSeededTreeToMatch(dir)

    expect(fileIn(dir, tree, 'app.ts')).toContain('<<<<<<<')
  })

  it('re-hashes everything when there is no index', async () => {
    const dir = repo()
    rmSync(join(dir, '.git', 'index'))
    write(dir, 'app.ts', 'two\n')

    const tree = await expectFullRehash(dir)

    expect(fileIn(dir, tree, 'app.ts')).toBe('two\n')
  })

  it('re-hashes everything when the index cannot be read', async () => {
    const dir = repo()
    writeFileSync(join(dir, '.git', 'index'), 'not an index')

    await expectFullRehash(dir)
  })

  it('reads a locked index without touching it or its lock', async () => {
    const dir = repo()
    write(dir, 'app.ts', 'two\n')
    writeFileSync(join(dir, '.git', 'index.lock'), 'held')

    await expectSeededTreeToMatch(dir)

    expect(readFileSync(join(dir, '.git', 'index.lock'), 'utf8')).toBe('held')
  })

  it('matches in a linked worktree, from that worktree’s own index', async () => {
    const main = repo()
    const linked = join(folder('quirky-seeded-linked-'), 'wt')
    git(main, 'worktree', 'add', '--quiet', linked, '-b', 'side')
    write(linked, 'staged.ts', 's\n')
    git(linked, 'add', 'staged.ts')
    write(linked, 'app.ts', 'linked\n')
    write(main, 'app.ts', 'main only\n')

    const tree = await expectSeededTreeToMatch(linked)

    expect(fileIn(linked, tree, 'app.ts')).toBe('linked\n')
  })

  it('takes only a subfolder’s changes, leaving the rest as in HEAD', async () => {
    const dir = repo({
      'outside.ts': 'head\n',
      'pkg/inner.ts': 'in\n',
      'pkg/assumed.ts': 'x\n',
      'pkg/gone.ts': 'g\n'
    })
    write(dir, 'outside.ts', 'staged outside\n')
    write(dir, 'outside-new.ts', 'new outside\n')
    git(dir, 'add', 'outside.ts', 'outside-new.ts')
    write(dir, 'outside.ts', 'edited outside\n')
    git(dir, 'update-index', '--assume-unchanged', 'pkg/assumed.ts')
    write(dir, 'pkg/assumed.ts', 'x edited\n')
    write(dir, 'pkg/inner.ts', 'in edited\n')
    write(dir, 'pkg/fresh.ts', 'fresh\n')
    rmSync(join(dir, 'pkg', 'gone.ts'))

    const tree = await expectSeededTreeToMatch(join(dir, 'pkg'))

    expect(git(dir, 'ls-tree', '-r', '--name-only', tree).split('\n').filter(Boolean)).toEqual([
      'outside.ts',
      'pkg/assumed.ts',
      'pkg/fresh.ts',
      'pkg/inner.ts'
    ])
    expect(fileIn(dir, tree, 'outside.ts')).toBe('head\n')
    expect(fileIn(dir, tree, 'pkg/assumed.ts')).toBe('x edited\n')
  })

  it.each(['input', 'true'])('matches with core.autocrlf=%s and CRLF on disk', async (autocrlf) => {
    const dir = repo({ 'app.ts': 'one\ntwo\n', 'other.ts': 'o\n' })
    git(dir, 'config', 'core.autocrlf', autocrlf)
    rmSync(join(dir, 'app.ts'))
    git(dir, 'checkout', '--', 'app.ts')
    write(dir, 'other.ts', 'o\r\np\r\n')
    write(dir, 'new.ts', 'n\r\n')

    const tree = await expectSeededTreeToMatch(dir)

    expect(fileIn(dir, tree, 'app.ts')).toBe('one\ntwo\n')
    expect(fileIn(dir, tree, 'new.ts')).toBe('n\n')
  })

  it('matches with a split index', async () => {
    const dir = repo()
    git(dir, 'update-index', '--split-index')
    write(dir, 'staged.ts', 's\n')
    git(dir, 'add', 'staged.ts')
    write(dir, 'app.ts', 'two\n')

    await expectSeededTreeToMatch(dir)
  })

  it('does not hash files the index already knows are unchanged', async () => {
    const dir = repo()
    const log = join(folder('quirky-seeded-log-'), 'cleaned')
    git(dir, 'config', 'filter.count.clean', `echo %f >> '${log}'; cat`)
    write(dir, '.gitattributes', '*.dat filter=count\n')
    write(dir, 'untouched.dat', 'u\n')
    write(dir, 'touched.dat', 't\n')
    // older than any index written from here on, so git has no reason to read them again
    const past = Math.floor(Date.now() / 1000) - 60
    for (const name of ['.gitattributes', 'app.ts', 'untouched.dat', 'touched.dat']) {
      utimesSync(join(dir, name), past, past)
    }
    git(dir, 'add', '-A')
    git(dir, 'commit', '--quiet', '-m', 'data')
    git(dir, 'update-index', '--really-refresh')
    write(dir, 'touched.dat', 'changed\n')
    writeFileSync(log, '')

    expect(await seededTree(dir)).not.toBeNull()

    const hashed = readFileSync(log, 'utf8').split('\n').filter(Boolean)
    expect([...new Set(hashed)]).toEqual(['touched.dat'])
  })

  it('re-hashes everything when an attributes file differs from HEAD', async () => {
    const dir = repo({ 'crlf.txt': 'one\r\n' })
    write(dir, '.gitattributes', '*.txt text eol=lf\n')

    const tree = await expectFullRehash(dir)

    expect(fileIn(dir, tree, 'crlf.txt')).toBe('one\n')
  })

  // the one known difference: finding such files means reading every file the index holds
  it('keeps the committed bytes of an untouched file its own attributes would rewrite', async () => {
    const dir = repo({ 'crlf.txt': 'one\r\n' })
    const past = Math.floor(Date.now() / 1000) - 60
    utimesSync(join(dir, 'crlf.txt'), past, past)
    git(dir, 'update-index', '--really-refresh')
    write(dir, '.gitattributes', '*.txt text eol=lf\n')
    git(dir, 'add', '.gitattributes')
    git(dir, 'commit', '--quiet', '-m', 'attributes')

    expect(fileIn(dir, await treeOf(dir, true), 'crlf.txt')).toBe('one\r\n')
    expect(fileIn(dir, await treeOf(dir, false), 'crlf.txt')).toBe('one\n')
  })

  it.each([
    ['core.checkStat', 'minimal'],
    ['core.trustctime', 'false'],
    ['core.sparseCheckout', 'true']
  ])('re-hashes everything with %s=%s', async (key, value) => {
    const dir = repo()
    git(dir, 'config', key, value)
    write(dir, 'app.ts', 'two\n')

    await expectFullRehash(dir)
  })
})
