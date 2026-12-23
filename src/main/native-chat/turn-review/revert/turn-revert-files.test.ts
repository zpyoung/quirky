// Reverting against real repositories and real files. The unsaved-text gateway is the one double:
// its own tests cover the windows.

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TurnRevertTarget, UnsavedTextGateway } from '../../../../shared/turn-changes-review'
import { parseUnifiedPatchHunks } from '../../../../shared/unified-patch-hunks'
import { listTreeChanges, snapshotWorkspaceTree } from '../../../git/turn-tree-snapshot'
import { readTurnDiff } from '../../../runtime/rpc/methods/structured-agent-session-turn-diff'
import type * as DiskFileModule from './revert-disk-file'
import type * as MergeModule from './three-way-merge'
import { revertTurnFiles } from './turn-revert-files'

type Change = Parameters<typeof DiskFileModule.applyDiskChange>[0]

const hooks = vi.hoisted(() => ({
  duringMerge: null as null | (() => Promise<void>),
  answerWrite: null as null | ((path: string) => DiskFileModule.DiskChangeResult | undefined),
  beforeWrite: null as null | ((path: string) => Promise<void>),
  afterWrite: null as null | ((path: string) => Promise<void>)
}))

vi.mock('./three-way-merge', async (importOriginal) => {
  const actual = await importOriginal<typeof MergeModule>()
  return {
    ...actual,
    threeWayMerge: async (ours: string, base: string, theirs: string) => {
      await hooks.duringMerge?.()
      return actual.threeWayMerge(ours, base, theirs)
    }
  }
})

vi.mock('./revert-disk-file', async (importOriginal) => {
  const actual = await importOriginal<typeof DiskFileModule>()
  return {
    ...actual,
    applyDiskChange: async (change: Change) => {
      await hooks.beforeWrite?.(change.file.path)
      const result = hooks.answerWrite?.(change.file.path) ?? (await actual.applyDiskChange(change))
      await hooks.afterWrite?.(change.file.path)
      return result
    }
  }
})

const temps: string[] = []
const locked: string[] = []

afterEach(async () => {
  hooks.duringMerge = null
  hooks.answerWrite = null
  hooks.beforeWrite = null
  hooks.afterWrite = null
  await Promise.all(locked.splice(0).map((dir) => chmod(dir, 0o755)))
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

type Tree = Record<string, string | Buffer | null>

async function temp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'quirky-turn-revert-'))
  temps.push(dir)
  return dir
}

async function put(folder: string, files: Tree): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const file = join(folder, path)
    if (content === null) {
      await rm(file)
    } else {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, content)
    }
  }
}

/** A repository at `before`, with one turn that left it at `after`. */
async function turn(
  before: Tree,
  after: Tree,
  options: {
    subfolder?: string
    config?: Record<string, string>
    prepare?: (folder: string) => Promise<void>
    /** What the turn did that writing `after` does not. */
    finish?: (folder: string) => Promise<void>
  } = {}
) {
  const repo = await temp()
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  git('init', '--quiet')
  git('config', 'user.name', 'Quirky Test')
  git('config', 'user.email', 'quirky@example.test')
  git('config', 'core.autocrlf', 'false')
  for (const [key, value] of Object.entries(options.config ?? {})) {
    git('config', key, value)
  }
  const prefix = options.subfolder ? `${options.subfolder}/` : ''
  const folder = join(repo, options.subfolder ?? '')
  await mkdir(folder, { recursive: true })
  await put(folder, { 'keep.txt': 'keep\n', ...before })
  await options.prepare?.(folder)
  git('add', '-A')
  git('commit', '--quiet', '-m', 'base')
  const snapshot = async () => {
    const taken = await snapshotWorkspaceTree(folder, { subfolder: true })
    if (!('tree' in taken)) {
      throw new Error('snapshot failed')
    }
    return taken.tree
  }
  const fromTree = await snapshot()
  await put(folder, after)
  await options.finish?.(folder)
  const toTree = await snapshot()
  const files = await listTreeChanges(folder, fromTree, toTree)
  const source = { folder, fromTree, toTree, prefix, files }

  /** The ids the diff tab would send for this file. */
  const hunkIds = async (path: string): Promise<string[]> => {
    const diff = await readTurnDiff(
      {
        itemBody: async () => ({
          kind: 'turn-changes',
          turnId: 't1',
          source: 'git-tree',
          fromTree,
          toTree,
          files
        }),
        directory: async () => folder
      },
      't1',
      path
    )
    if (!diff.ok) {
      throw new Error(`no diff for ${path}`)
    }
    return parseUnifiedPatchHunks(path, diff.patch).map((hunk) => hunk.id)
  }
  const hunks = async (path: string, ...picked: number[]): Promise<TurnRevertTarget> => {
    const ids = await hunkIds(path)
    return {
      kind: 'hunks',
      path,
      hunkIds: picked.length === 0 ? ids : picked.map((index) => ids[index]!)
    }
  }
  const read = (path: string) => readFile(join(folder, path), 'utf8')
  return { repo, folder, source, hunks, hunkIds, read, git }
}

type Release = Parameters<Awaited<ReturnType<UnsavedTextGateway['collect']>>['release']>

/** Open windows, each with its unsaved text by workspace-relative path. */
function windows(
  buffers: Record<string, Record<string, string>> = {},
  held: { silent?: boolean; combinedDiff?: boolean } = {}
) {
  const releases: Release[] = []
  const asked: string[][] = []
  const gateway: UnsavedTextGateway = {
    collect: async ({ paths }) => {
      asked.push(paths)
      return {
        texts: Object.entries(buffers).flatMap(([clientId, files]) =>
          paths.flatMap((path) =>
            files[path] === undefined ? [] : [{ clientId, path, text: files[path] }]
          )
        ),
        silentPaths: held.silent ? paths : [],
        combinedDiffPaths: held.combinedDiff ? paths : [],
        release: async (...released) => {
          releases.push(released)
        }
      }
    }
  }
  return { gateway, releases, asked }
}

function revert(
  subject: Awaited<ReturnType<typeof turn>>,
  targets: TurnRevertTarget[],
  open = windows(),
  options: { reverted?: string[]; workspaceRoot?: string; now?: () => number } = {}
) {
  return revertTurnFiles(
    {
      gateway: open.gateway,
      workspaceId: 'workspace-1',
      workspaceRoot: options.workspaceRoot ?? subject.folder,
      logger: { warn: () => {} },
      ...(options.now ? { now: options.now } : {})
    },
    subject.source,
    targets,
    new Set(options.reverted ?? [])
  )
}

const lines = (...values: string[]) => values.map((value) => `${value}\n`).join('')
const filler = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => `line ${from + index}`)

// Two changes far enough apart to be two hunks.
const BEFORE = lines('delay = 400', ...filler(2, 19), 'tries = 3')
const AFTER = lines('delay = 200', ...filler(2, 19), 'tries = 9')

describe('reverting changes', () => {
  it('removes only the picked hunk, and records it without the path', async () => {
    const subject = await turn({ 'a.ts': BEFORE }, { 'a.ts': AFTER })
    const target = await subject.hunks('a.ts', 0)
    const open = windows()

    const result = await revert(subject, [target], open)

    expect(result).toMatchObject({
      ok: true,
      files: [{ path: 'a.ts', state: 'reverted' }],
      written: ['a.ts'],
      record: target.kind === 'hunks' ? target.hunkIds : []
    })
    expect(await subject.read('a.ts')).toBe(lines('delay = 400', ...filler(2, 19), 'tries = 9'))
    expect(open.releases).toHaveLength(1)
    expect(open.releases[0]).toEqual([
      [],
      [{ path: 'a.ts', before: expect.anything(), after: expect.anything() }]
    ])
  })

  it('records the path once every hunk is reverted, counting the earlier ones', async () => {
    const subject = await turn({ 'a.ts': BEFORE }, { 'a.ts': AFTER })
    const [first, second] = await subject.hunkIds('a.ts')
    await revert(subject, [await subject.hunks('a.ts', 0)])

    const result = await revert(subject, [await subject.hunks('a.ts', 1)], windows(), {
      reverted: [first!]
    })

    expect(result).toMatchObject({ ok: true, record: [second, 'a.ts'] })
    expect(await subject.read('a.ts')).toBe(BEFORE)
  })

  it('keeps a later edit on other lines', async () => {
    const subject = await turn({ 'a.ts': BEFORE }, { 'a.ts': AFTER })
    await put(subject.folder, { 'a.ts': AFTER.replace('line 10', 'mine') })

    await revert(subject, [await subject.hunks('a.ts')])

    expect(await subject.read('a.ts')).toBe(BEFORE.replace('line 10', 'mine'))
  })

  it('leaves an overlapping file alone, shows what it holds now, and reverts the others', async () => {
    const subject = await turn(
      { 'a.ts': BEFORE, 'b.ts': 'one\n' },
      { 'a.ts': AFTER, 'b.ts': 'two\n' }
    )
    const mine = AFTER.replace('delay = 200', 'delay = 300')
    await put(subject.folder, { 'a.ts': mine })

    const result = await revert(subject, [await subject.hunks('a.ts'), await subject.hunks('b.ts')])

    expect(result).toMatchObject({
      ok: true,
      files: [
        { path: 'a.ts', state: 'left-alone', reason: 'overlap' },
        { path: 'b.ts', state: 'reverted' }
      ],
      written: ['b.ts']
    })
    const [left] = result.ok ? result.files : []
    expect(left?.current).toContain('delay = 300')
    expect(await subject.read('a.ts')).toBe(mine)
    expect(await subject.read('b.ts')).toBe('one\n')
  })

  it('counts a change already undone by hand as reverted, without writing', async () => {
    const subject = await turn({ 'a.ts': BEFORE }, { 'a.ts': AFTER })
    const target = await subject.hunks('a.ts')
    await put(subject.folder, { 'a.ts': BEFORE })
    const open = windows()

    const result = await revert(subject, [target], open)

    expect(result).toMatchObject({ ok: true, files: [{ state: 'reverted' }], written: [] })
    expect(open.releases).toEqual([[[], []]])
  })

  it('never reports an id the turn’s patch does not have as reverted', async () => {
    const subject = await turn({ 'a.ts': BEFORE }, { 'a.ts': AFTER })
    const target = await subject.hunks('a.ts', 0)
    const ids = target.kind === 'hunks' ? target.hunkIds : []

    const result = await revert(subject, [
      { kind: 'hunks', path: 'a.ts', hunkIds: [...ids, '0123456789abcdef'] }
    ])

    expect(result).toMatchObject({
      ok: true,
      files: [{ path: 'a.ts', state: 'left-alone' }],
      record: []
    })
    expect(await subject.read('a.ts')).toBe(AFTER)
  })

  it.each([
    ['a file the turn did not change', { kind: 'delete-created', path: 'keep.txt' }],
    ['a modified file named as created', { kind: 'delete-created', path: 'a.ts' }],
    ['a modified file named as deleted', { kind: 'restore-path', path: 'a.ts' }]
  ] as const)('leaves %s alone', async (_name, target) => {
    const subject = await turn({ 'a.ts': BEFORE }, { 'a.ts': AFTER })

    const result = await revert(subject, [target])

    expect(result).toMatchObject({ ok: true, files: [{ state: 'left-alone' }], written: [] })
    expect(await subject.read('a.ts')).toBe(AFTER)
    expect(await subject.read('keep.txt')).toBe('keep\n')
  })

  it('combines two targets naming the same file into one outcome', async () => {
    const subject = await turn({ 'a.ts': BEFORE }, { 'a.ts': AFTER })

    const result = await revert(subject, [
      await subject.hunks('a.ts', 0),
      await subject.hunks('a.ts', 1)
    ])

    expect(result.ok && result.files).toEqual([{ path: 'a.ts', state: 'reverted' }])
    expect(await subject.read('a.ts')).toBe(BEFORE)
  })

  it('refuses two different kinds of target for one file', async () => {
    const subject = await turn({ 'a.ts': BEFORE }, { 'a.ts': AFTER })

    const result = await revert(subject, [
      await subject.hunks('a.ts'),
      { kind: 'delete-created', path: 'a.ts' }
    ])

    expect(result.ok && result.files).toEqual([{ path: 'a.ts', state: 'left-alone' }])
    expect(await subject.read('a.ts')).toBe(AFTER)
  })

  it('reverts in a folder inside a repository, asking windows from the workspace above it', async () => {
    const subject = await turn(
      { 'a.ts': BEFORE, 'gone.ts': 'gone\n' },
      { 'a.ts': AFTER, 'gone.ts': null },
      { subfolder: 'packages/app' }
    )
    const open = windows()

    const result = await revert(
      subject,
      [await subject.hunks('a.ts'), { kind: 'restore-path', path: 'gone.ts' }],
      open,
      { workspaceRoot: subject.repo }
    )

    expect(result).toMatchObject({ ok: true, written: ['a.ts', 'gone.ts'] })
    expect(open.asked).toEqual([['packages/app/a.ts', 'packages/app/gone.ts']])
    expect(await subject.read('a.ts')).toBe(BEFORE)
    expect(await subject.read('gone.ts')).toBe('gone\n')
  })
})

describe('unsaved text', () => {
  it('takes the change out of the file and out of each window’s text', async () => {
    const subject = await turn({ 'a.ts': BEFORE }, { 'a.ts': AFTER })
    const typed = AFTER.replace('line 10', 'typed')
    const other = AFTER.replace('line 14', 'also typed')
    const open = windows({ one: { 'a.ts': typed }, two: { 'a.ts': other } })

    const result = await revert(subject, [await subject.hunks('a.ts')], open)

    expect(result).toMatchObject({ ok: true, files: [{ state: 'reverted' }] })
    expect(open.releases).toHaveLength(1)
    expect(open.releases[0]![0]).toEqual([
      {
        clientId: 'one',
        path: 'a.ts',
        expected: typed,
        text: BEFORE.replace('line 10', 'typed')
      },
      {
        clientId: 'two',
        path: 'a.ts',
        expected: other,
        text: BEFORE.replace('line 14', 'also typed')
      }
    ])
  })

  it('leaves the file when any one window edited the same lines', async () => {
    const subject = await turn({ 'a.ts': BEFORE }, { 'a.ts': AFTER })
    const open = windows({
      one: { 'a.ts': AFTER.replace('line 10', 'typed') },
      two: { 'a.ts': AFTER.replace('delay = 200', 'delay = 250') }
    })

    const result = await revert(subject, [await subject.hunks('a.ts')], open)

    expect(result).toMatchObject({
      ok: true,
      files: [{ state: 'left-alone', reason: 'unsaved-overlap' }]
    })
    expect(await subject.read('a.ts')).toBe(AFTER)
    expect(open.releases).toEqual([[[], []]])
  })

  it('keeps a window’s own line endings and missing byte order mark', async () => {
    const before = `\uFEFF${BEFORE.replaceAll('\n', '\r\n')}`
    const after = `\uFEFF${AFTER.replaceAll('\n', '\r\n')}`
    const subject = await turn({ 'a.ts': before }, { 'a.ts': after })
    const typed = AFTER.replace('line 10', 'typed').replaceAll('\n', '\r\n')
    const open = windows({ one: { 'a.ts': typed } })

    await revert(subject, [await subject.hunks('a.ts')], open)

    expect(await subject.read('a.ts')).toBe(before)
    expect(open.releases[0]![0][0]?.text).toBe(
      BEFORE.replace('line 10', 'typed').replaceAll('\n', '\r\n')
    )
  })

  it.each([
    ['combined-diff-unsaved', { combinedDiff: true }],
    ['window-silent', { silent: true }]
  ] as const)('leaves a file alone as %s', async (reason, held) => {
    const subject = await turn({ 'a.ts': BEFORE }, { 'a.ts': AFTER })
    const open = windows({}, held)

    const result = await revert(subject, [await subject.hunks('a.ts')], open)

    expect(result).toMatchObject({ ok: true, files: [{ state: 'left-alone', reason }] })
    expect(await subject.read('a.ts')).toBe(AFTER)
    expect(open.releases).toEqual([[[], []]])
  })

  it('does not call a file reverted while a window still holds the change over it', async () => {
    const subject = await turn({ 'a.ts': BEFORE }, { 'a.ts': AFTER })
    const target = await subject.hunks('a.ts')
    await put(subject.folder, { 'a.ts': BEFORE })
    const open = windows({ one: { 'a.ts': AFTER.replace('line 10', 'typed') } })

    const result = await revert(subject, [target], open)

    expect(result).toMatchObject({ ok: true, files: [{ reason: 'unsaved-overlap' }] })
    expect(open.releases).toEqual([[[], []]])
  })
})

describe('a file changing while the revert works', () => {
  it('starts again and keeps the change made meanwhile', async () => {
    const subject = await turn({ 'a.ts': BEFORE }, { 'a.ts': AFTER })
    const target = await subject.hunks('a.ts')
    let once = false
    hooks.duringMerge = async () => {
      if (!once) {
        once = true
        await put(subject.folder, { 'a.ts': AFTER.replace('line 10', 'meanwhile') })
      }
    }
    const open = windows()

    const result = await revert(subject, [target], open)

    expect(result).toMatchObject({ ok: true, files: [{ state: 'reverted' }] })
    expect(await subject.read('a.ts')).toBe(BEFORE.replace('line 10', 'meanwhile'))
    expect(open.asked).toHaveLength(2)
    expect(open.releases).toHaveLength(2)
    expect(open.releases[0]).toEqual([[], []])
  })

  it('gives up after three restarts and says the file kept changing', async () => {
    const subject = await turn(
      { 'a.ts': BEFORE, 'b.ts': 'one\n' },
      { 'a.ts': AFTER, 'b.ts': 'two\n' }
    )
    const targets = [await subject.hunks('a.ts'), await subject.hunks('b.ts')]
    let edits = 0
    hooks.duringMerge = async () => {
      edits += 1
      await put(subject.folder, { 'a.ts': AFTER.replace('line 10', `edit ${edits}`) })
    }
    const open = windows()

    const result = await revert(subject, targets, open)

    expect(result).toMatchObject({
      ok: true,
      files: [
        { path: 'a.ts', state: 'left-alone', reason: 'changed-since' },
        { path: 'b.ts', state: 'reverted' }
      ]
    })
    expect(await subject.read('a.ts')).toBe(AFTER.replace('line 10', `edit ${edits}`))
    expect(open.releases).toHaveLength(4)
  })

  it('starts again when the windows’ hold is about to run out', async () => {
    const subject = await turn({ 'a.ts': BEFORE }, { 'a.ts': AFTER })
    let calls = 0
    const open = windows()

    await revert(subject, [await subject.hunks('a.ts')], open, {
      // the first attempt reads as having taken nine seconds
      now: () => (++calls === 2 ? 9_000 : 0)
    })

    expect(open.releases).toHaveLength(2)
    expect(await subject.read('a.ts')).toBe(BEFORE)
  })

  it('leaves a file changed between the last check and its write', async () => {
    const subject = await turn({ 'a.ts': BEFORE }, { 'a.ts': AFTER })
    const mine = AFTER.replace('line 10', 'last moment')
    hooks.beforeWrite = async () => put(subject.folder, { 'a.ts': mine })

    const result = await revert(subject, [await subject.hunks('a.ts')])

    expect(result).toMatchObject({ ok: true, files: [{ reason: 'changed-since' }], written: [] })
    expect(await subject.read('a.ts')).toBe(mine)
  })

  it('releases the windows once when the work throws', async () => {
    const subject = await turn({ 'a.ts': BEFORE }, { 'a.ts': AFTER })
    const target = await subject.hunks('a.ts')
    let calls = 0
    const open = windows()

    await expect(
      revert(subject, [target], open, {
        now: () => {
          if (++calls === 2) {
            throw new Error('clock')
          }
          return 0
        }
      })
    ).rejects.toThrow('clock')

    expect(open.releases).toEqual([[[], []]])
  })
})

describe('a folder swapped for a link while the revert works', () => {
  const SECRET = 'delay = secret'

  /** A turn in `src/`, and a way to put a link to an outside folder in its place. */
  async function swappable(before: Tree, after: Tree, outsideFiles: Tree) {
    const subject = await turn(before, after)
    const outside = await temp()
    await put(outside, outsideFiles)
    const swap = async () => {
      await rename(join(subject.folder, 'src'), join(subject.folder, 'aside'))
      await symlink(outside, join(subject.folder, 'src'))
    }
    return { subject, outside, swap }
  }

  function duringAsk(swap: () => Promise<void>) {
    const open = windows()
    const gateway: UnsavedTextGateway = {
      collect: async (input) => {
        await swap()
        return open.gateway.collect(input)
      }
    }
    return { ...open, gateway }
  }

  it('returns nothing from a file outside when the swap happens while windows are asked', async () => {
    const theirs = AFTER.replace('delay = 200', SECRET)
    const { subject, outside, swap } = await swappable(
      { 'src/a.ts': BEFORE },
      { 'src/a.ts': AFTER },
      { 'a.ts': theirs }
    )
    const target = await subject.hunks('src/a.ts')

    const result = await revert(subject, [target], duringAsk(swap))

    expect(result).toMatchObject({ ok: true, files: [{ state: 'left-alone' }], written: [] })
    expect(JSON.stringify(result)).not.toContain(SECRET)
    expect(await readFile(join(outside, 'a.ts'), 'utf8')).toBe(theirs)
  })

  it('does not take a file for deleted because the other side of the link has none', async () => {
    const { subject, swap } = await swappable({}, { 'src/new.ts': 'made\n' }, {})

    const result = await revert(
      subject,
      [{ kind: 'delete-created', path: 'src/new.ts' }],
      duringAsk(swap)
    )

    expect(result).toMatchObject({ ok: true, files: [{ state: 'left-alone' }], record: [] })
    expect(await readFile(join(subject.folder, 'aside', 'new.ts'), 'utf8')).toBe('made\n')
  })

  it('leaves the file when the swap happens before the reread', async () => {
    const { subject, outside, swap } = await swappable(
      { 'src/a.ts': BEFORE },
      { 'src/a.ts': AFTER },
      { 'a.ts': AFTER }
    )
    const target = await subject.hunks('src/a.ts')
    hooks.duringMerge = async () => {
      hooks.duringMerge = null
      await swap()
    }

    const result = await revert(subject, [target])

    expect(result).toMatchObject({ ok: true, files: [{ state: 'left-alone' }], written: [] })
    expect(await readFile(join(outside, 'a.ts'), 'utf8')).toBe(AFTER)
  })
})

describe('a save that could only be kept beside its file', () => {
  const held = '.quirky-revert-kept-held'

  it('fails the revert, naming the file and where the save is', async () => {
    const subject = await turn(
      { 'a.ts': 'one\n', 'src/b.ts': 'one\n' },
      { 'a.ts': 'two\n', 'src/b.ts': 'two\n' }
    )
    const targets = [await subject.hunks('a.ts'), await subject.hunks('src/b.ts')]
    hooks.answerWrite = (path) =>
      path === 'src/b.ts'
        ? { displaced: ['first', 'second'].map((n) => join(subject.folder, 'src', `${held}-${n}`)) }
        : undefined

    const result = await revert(subject, targets)

    expect(result).toEqual({
      ok: false,
      reason: 'write-failed',
      differs: ['src/b.ts', `src/${held}-first`, `src/${held}-second`]
    })
    expect(await subject.read('a.ts')).toBe('two\n')
  })

  it('names it too when it happens while a file is being put back', async () => {
    const body = lines(...filler(1, 8))
    const subject = await turn(
      { 'old.ts': body },
      { 'old.ts': null, 'new.ts': body.replace('line 3', 'edited') }
    )
    let writes = 0
    // the old path is written, the new one has moved, and taking the old one away is displaced
    hooks.answerWrite = () => {
      writes += 1
      if (writes === 2) {
        return 'changed'
      }
      return writes === 3 ? { displaced: [join(subject.folder, held)] } : undefined
    }

    const result = await revert(subject, [{ kind: 'restore-path', path: 'new.ts' }])

    expect(result).toMatchObject({ ok: false, differs: expect.arrayContaining([held]) })
  })
})

describe('a write that fails', () => {
  async function twoFiles() {
    const subject = await turn(
      { 'a.ts': 'one\n', 'locked/b.ts': 'one\n' },
      { 'a.ts': 'two\n', 'locked/b.ts': 'two\n' }
    )
    const targets = [await subject.hunks('a.ts'), await subject.hunks('locked/b.ts')]
    const dir = join(subject.folder, 'locked')
    await chmod(dir, 0o555)
    locked.push(dir)
    return { subject, targets }
  }

  it('puts back the files already written', async () => {
    const { subject, targets } = await twoFiles()
    const open = windows({ one: { 'a.ts': 'two\ntyped\n' } })

    const result = await revert(subject, targets, open)

    expect(result).toEqual({ ok: false, reason: 'write-failed', differs: [] })
    expect(await subject.read('a.ts')).toBe('two\n')
    expect(await subject.read('locked/b.ts')).toBe('two\n')
    expect(open.releases).toEqual([[[], []]])
  })

  it('leaves and names a written file that someone changed since', async () => {
    const { subject, targets } = await twoFiles()
    let once = false
    hooks.afterWrite = async (path) => {
      if (path === 'a.ts' && !once) {
        once = true
        await put(subject.folder, { 'a.ts': 'theirs\n' })
      }
    }

    const result = await revert(subject, targets)

    expect(result).toEqual({ ok: false, reason: 'write-failed', differs: ['a.ts'] })
    expect(await subject.read('a.ts')).toBe('theirs\n')
  })

  it('leaves no temporary files behind', async () => {
    const { subject, targets } = await twoFiles()

    await revert(subject, targets)

    expect((await readdir(subject.folder)).sort()).toEqual(['.git', 'a.ts', 'keep.txt', 'locked'])
  })
})

describe('created, deleted and renamed files', () => {
  it('deletes a created file that holds what the turn left, from disk and clean windows', async () => {
    const subject = await turn({}, { 'new.ts': 'made\n' })
    const open = windows()

    const result = await revert(subject, [{ kind: 'delete-created', path: 'new.ts' }], open)

    expect(result).toMatchObject({ ok: true, record: ['new.ts'], written: ['new.ts'] })
    expect(existsSync(join(subject.folder, 'new.ts'))).toBe(false)
    expect(open.releases[0]![1]).toEqual([
      { path: 'new.ts', before: expect.anything(), after: null }
    ])
  })

  it.each([
    ['on disk', 'changed-since', 'made\nmore\n', {}],
    ['in a window', 'unsaved-overlap', 'made\n', { one: { 'new.ts': 'made\nmore\n' } }]
  ] as const)('keeps a created file changed %s', async (_where, reason, disk, buffers) => {
    const subject = await turn({}, { 'new.ts': 'made\n' })
    await put(subject.folder, { 'new.ts': disk })

    const result = await revert(
      subject,
      [{ kind: 'delete-created', path: 'new.ts' }],
      windows(buffers)
    )

    expect(result).toMatchObject({ ok: true, files: [{ state: 'left-alone', reason }] })
    expect(await subject.read('new.ts')).toBe(disk)
  })

  it('restores a deleted file when its old path is free', async () => {
    const subject = await turn({ 'deep/gone.ts': 'gone\n' }, { 'deep/gone.ts': null })
    await rm(join(subject.folder, 'deep'), { recursive: true, force: true })

    const result = await revert(subject, [{ kind: 'restore-path', path: 'deep/gone.ts' }])

    expect(result).toMatchObject({ ok: true, record: ['deep/gone.ts'] })
    expect(await subject.read('deep/gone.ts')).toBe('gone\n')
  })

  it('leaves whatever took a deleted file’s path', async () => {
    const subject = await turn({ 'gone.ts': 'gone\n' }, { 'gone.ts': null })
    await put(subject.folder, { 'gone.ts': 'mine\n' })

    const result = await revert(subject, [{ kind: 'restore-path', path: 'gone.ts' }])

    expect(result).toMatchObject({ ok: true, files: [{ reason: 'path-taken' }] })
    expect(await subject.read('gone.ts')).toBe('mine\n')
  })

  it('never overwrites a file that appears just before the write', async () => {
    const subject = await turn({ 'gone.ts': 'gone\n' }, { 'gone.ts': null })
    hooks.beforeWrite = async () => put(subject.folder, { 'gone.ts': 'mine\n' })

    const result = await revert(subject, [{ kind: 'restore-path', path: 'gone.ts' }])

    expect(result).toMatchObject({ ok: true, files: [{ reason: 'path-taken' }], written: [] })
    expect(await subject.read('gone.ts')).toBe('mine\n')
  })

  async function renamed() {
    const body = lines(...filler(1, 8))
    return {
      body,
      subject: await turn(
        { 'old.ts': body },
        { 'old.ts': null, 'new.ts': body.replace('line 3', 'edited') }
      )
    }
  }

  it('takes a rename back and records the new path', async () => {
    const { subject, body } = await renamed()
    const open = windows()

    const result = await revert(subject, [{ kind: 'restore-path', path: 'new.ts' }], open)

    expect(result).toMatchObject({
      ok: true,
      files: [{ path: 'new.ts', state: 'reverted' }],
      record: ['new.ts'],
      written: ['old.ts', 'new.ts']
    })
    expect(await subject.read('old.ts')).toBe(body)
    expect(existsSync(join(subject.folder, 'new.ts'))).toBe(false)
  })

  it('keeps a renamed file that changed since, and does not bring the old one back', async () => {
    const { subject } = await renamed()
    await put(subject.folder, { 'new.ts': 'mine\n' })

    const result = await revert(subject, [{ kind: 'restore-path', path: 'new.ts' }])

    expect(result).toMatchObject({ ok: true, files: [{ reason: 'changed-since' }] })
    expect(existsSync(join(subject.folder, 'old.ts'))).toBe(false)
    expect(await subject.read('new.ts')).toBe('mine\n')
  })

  it.each([
    ['its mode', 0o600, 0o600, 0o600],
    ['its mode from before the turn made it executable', 0o600, 0o700, 0o600],
    ['its mode from before the turn took its executable bit', 0o700, 0o600, 0o700],
    ['the rest of a mode the turn made executable', 0o644, 0o755, 0o644]
  ])('gives a renamed file %s', async (_name, start, end, wanted) => {
    const body = lines(...filler(1, 8))
    const subject = await turn(
      { 'old.ts': body },
      { 'old.ts': null, 'new.ts': body.replace('line 3', 'edited') },
      {
        prepare: (folder) => chmod(join(folder, 'old.ts'), start),
        finish: (folder) => chmod(join(folder, 'new.ts'), end)
      }
    )

    const result = await revert(subject, [{ kind: 'restore-path', path: 'new.ts' }])

    expect(result).toMatchObject({ ok: true, files: [{ state: 'reverted' }] })
    expect((await lstat(join(subject.folder, 'old.ts'))).mode & 0o777).toBe(wanted)
  })

  it('takes the old file away again when the new one changes mid-write', async () => {
    const { subject } = await renamed()
    hooks.afterWrite = async (path) => {
      if (path === 'old.ts') {
        hooks.afterWrite = null
        await put(subject.folder, { 'new.ts': 'mine\n' })
      }
    }

    const result = await revert(subject, [{ kind: 'restore-path', path: 'new.ts' }])

    expect(result).toMatchObject({ ok: true, files: [{ reason: 'changed-since' }], written: [] })
    expect(existsSync(join(subject.folder, 'old.ts'))).toBe(false)
    expect(await subject.read('new.ts')).toBe('mine\n')
  })
})

describe('what a file is kept as', () => {
  it('keeps CRLF endings', async () => {
    const crlf = (text: string) => text.replaceAll('\n', '\r\n')
    const subject = await turn({ 'a.ts': crlf(BEFORE) }, { 'a.ts': crlf(AFTER) })

    await revert(subject, [await subject.hunks('a.ts', 0)])

    expect(await subject.read('a.ts')).toBe(crlf(AFTER.replace('delay = 200', 'delay = 400')))
  })

  it('keeps CRLF endings that git stores as LF', async () => {
    const crlf = (text: string) => text.replaceAll('\n', '\r\n')
    const subject = await turn(
      { 'a.ts': crlf(BEFORE), 'gone.ts': 'gone\r\n' },
      { 'a.ts': crlf(AFTER), 'gone.ts': null, 'new.ts': 'made\r\n' },
      { config: { 'core.autocrlf': 'true' } }
    )

    const result = await revert(subject, [
      await subject.hunks('a.ts'),
      { kind: 'restore-path', path: 'gone.ts' },
      { kind: 'delete-created', path: 'new.ts' }
    ])

    expect(result.ok && result.files.map((file) => file.state)).toEqual([
      'reverted',
      'reverted',
      'reverted'
    ])
    expect(await subject.read('a.ts')).toBe(crlf(BEFORE))
    expect(await subject.read('gone.ts')).toBe('gone\r\n')
  })

  it('keeps a missing final newline and the file’s mode', async () => {
    const subject = await turn(
      { 'run.sh': '#!/bin/sh\necho one' },
      { 'run.sh': '#!/bin/sh\necho two' },
      { prepare: (folder) => chmod(join(folder, 'run.sh'), 0o755) }
    )

    await revert(subject, [await subject.hunks('run.sh')])

    expect(await subject.read('run.sh')).toBe('#!/bin/sh\necho one')
    expect((await lstat(join(subject.folder, 'run.sh'))).mode & 0o777).toBe(0o755)
  })

  it('restores a deleted executable as one', async () => {
    const subject = await turn(
      { 'run.sh': 'echo\n' },
      { 'run.sh': null },
      { prepare: (folder) => chmod(join(folder, 'run.sh'), 0o755) }
    )

    await revert(subject, [{ kind: 'restore-path', path: 'run.sh' }])

    expect((await lstat(join(subject.folder, 'run.sh'))).mode & 0o100).toBe(0o100)
  })

  it.each([
    ['binary', Buffer.from([1, 0, 2]), Buffer.from([1, 0, 3])],
    ['not UTF-8', Buffer.from([0x63, 0xe9, 0x0a]), Buffer.from([0x63, 0xe8, 0x0a])],
    ['over 5 MB', `a\n${'x'.repeat(5 * 1024 * 1024)}`, `b\n${'x'.repeat(5 * 1024 * 1024)}`]
  ])('does not touch a file that is %s', async (_name, before, after) => {
    const subject = await turn({ 'a.bin': before }, { 'a.bin': after })

    const result = await revert(subject, [
      { kind: 'hunks', path: 'a.bin', hunkIds: ['0123456789abcdef'] }
    ])

    expect(result).toMatchObject({ ok: true, files: [{ reason: 'unsupported' }], written: [] })
    expect((await readFile(join(subject.folder, 'a.bin'))).equals(Buffer.from(after))).toBe(true)
  })

  it('does not touch a symbolic link', async () => {
    const subject = await turn({ 'a.ts': 'one\n' }, { 'a.ts': 'two\n' })
    const target = await subject.hunks('a.ts')
    await rename(join(subject.folder, 'a.ts'), join(subject.folder, 'real.ts'))
    await symlink('real.ts', join(subject.folder, 'a.ts'))

    const result = await revert(subject, [target])

    expect(result).toMatchObject({ ok: true, files: [{ reason: 'unsupported' }] })
    expect(await subject.read('real.ts')).toBe('two\n')
  })

  it('refuses a path that leaves the folder through a link, before asking any window', async () => {
    const subject = await turn({ 'dir/a.ts': 'one\n' }, { 'dir/a.ts': 'two\n' })
    const target = await subject.hunks('dir/a.ts')
    const outside = await temp()
    await put(outside, { 'a.ts': 'two\n' })
    await rm(join(subject.folder, 'dir'), { recursive: true })
    await symlink(outside, join(subject.folder, 'dir'))
    const open = windows()

    const result = await revert(subject, [target], open)

    expect(result).toMatchObject({ ok: true, files: [{ reason: 'unsupported' }] })
    expect(await readFile(join(outside, 'a.ts'), 'utf8')).toBe('two\n')
    expect(open.asked).toEqual([])
  })

  it('does not write through a link put in place just before the write', async () => {
    const subject = await turn({ 'dir/a.ts': 'one\n' }, { 'dir/a.ts': 'two\n' })
    const outside = await temp()
    await put(outside, { 'a.ts': 'two\n' })
    hooks.beforeWrite = async () => {
      await rm(join(subject.folder, 'dir'), { recursive: true })
      await symlink(outside, join(subject.folder, 'dir'))
    }

    const result = await revert(subject, [await subject.hunks('dir/a.ts')])

    expect(result).toMatchObject({ ok: true, written: [] })
    expect(await readFile(join(outside, 'a.ts'), 'utf8')).toBe('two\n')
  })
})
