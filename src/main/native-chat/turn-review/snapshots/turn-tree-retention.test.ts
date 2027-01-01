import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { snapshotWorkspaceTree } from '../../../git/turn-tree-snapshot'
import { JournalHostDatabase } from '../../agent-session-journal/journal-host-database'
import { TURN_TREE_REFS_PREFIX } from './turn-tree-refs'
import { TurnTreeRetention } from './turn-tree-retention'

const temps: string[] = []
const databases: JournalHostDatabase[] = []
const retentions: TurnTreeRetention[] = []

afterEach(() => {
  for (const retention of retentions.splice(0)) {
    retention.dispose()
  }
  for (const database of databases.splice(0)) {
    database.close()
  }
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

function repo(): string {
  const dir = folder('quirky-turn-trees-')
  git(dir, 'init', '--quiet')
  git(dir, 'config', 'user.name', 'Quirky Test')
  git(dir, 'config', 'user.email', 'quirky@example.test')
  git(dir, 'config', 'commit.gpgSign', 'false')
  writeFileSync(join(dir, 'app.ts'), 'base\n')
  git(dir, 'add', 'app.ts')
  git(dir, 'commit', '--quiet', '-m', 'base')
  return dir
}

function openDatabase(): JournalHostDatabase {
  const database = JournalHostDatabase.open(folder('quirky-turn-trees-db-'))
  databases.push(database)
  return database
}

function retentionOver(
  database: JournalHostDatabase,
  options: {
    limit?: number
    retryDelaysMs?: number[]
    chatExists?: (sessionId: string) => boolean
    forgetChatNotes?: (sessionId: string) => Promise<void>
    markCardsExpired?: (sessionId: string, turnIds: readonly string[]) => Promise<void>
  } = {}
) {
  const warn = vi.fn()
  const retention = new TurnTreeRetention({
    database: () => database,
    chatExists: () => false,
    forgetChatNotes: () => {},
    markCardsExpired: async () => {},
    logger: { warn, error: vi.fn() },
    ...options
  })
  retentions.push(retention)
  return retention
}

async function treeOf(cwd: string): Promise<string> {
  const snapshot = await snapshotWorkspaceTree(cwd, { subfolder: true })
  if (!('tree' in snapshot)) {
    throw new Error(`expected a tree, got ${JSON.stringify(snapshot)}`)
  }
  return snapshot.tree
}

/** A turn whose two trees exist nowhere but in the snapshots taken here. */
async function turnIn(cwd: string, label: string) {
  writeFileSync(join(cwd, 'work.txt'), `${label} before\n`)
  const fromTree = await treeOf(cwd)
  writeFileSync(join(cwd, 'work.txt'), `${label} after\n`)
  const toTree = await treeOf(cwd)
  rmSync(join(cwd, 'work.txt'))
  return { turnId: label, cwd, fromTree, toTree }
}

function held(cwd: string, tree: string): boolean {
  try {
    git(cwd, 'cat-file', '-e', `${tree}^{tree}`)
    return true
  } catch {
    return false
  }
}

function prune(cwd: string): void {
  git(cwd, 'reflog', 'expire', '--expire=now', '--all')
  git(cwd, 'gc', '--quiet', '--prune=now')
}

function turnTreeRefs(cwd: string): string[] {
  return git(cwd, 'for-each-ref', '--format=%(refname)', TURN_TREE_REFS_PREFIX)
    .split('\n')
    .filter(Boolean)
}

describe('retained turn trees', () => {
  it('keeps both trees through a prune until the chat is deleted', async () => {
    const dir = repo()
    const retention = retentionOver(openDatabase())
    const turn = await turnIn(dir, 't1')
    const unheld = await turnIn(dir, 'never-retained')

    expect(await retention.retain('chat-a', turn)).toBe(true)
    prune(dir)

    expect(held(dir, turn.fromTree)).toBe(true)
    expect(held(dir, turn.toTree)).toBe(true)
    expect(held(dir, unheld.fromTree)).toBe(false)
    expect(await retention.readRetainedTurnTrees('chat-a', 't1')).toEqual({
      ok: true,
      fromTree: turn.fromTree,
      toTree: turn.toTree,
      folder: dir,
      prefix: ''
    })

    await retention.deleteSession('chat-a')
    prune(dir)

    expect(turnTreeRefs(dir)).toEqual([])
    expect(held(dir, turn.fromTree)).toBe(false)
    expect(await retention.readRetainedTurnTrees('chat-a', 't1')).toEqual({
      ok: false,
      reason: 'not-retained'
    })
  })

  it('keeps only the latest turns of each chat and touches no other ref', async () => {
    const dir = repo()
    git(dir, 'update-ref', 'refs/quirky/checkpoints/other/turn-1', 'HEAD')
    const retention = retentionOver(openDatabase(), { limit: 2 })
    const other = await turnIn(dir, 'other-chat')
    await retention.retain('chat-b', other)
    const turns: Awaited<ReturnType<typeof turnIn>>[] = []
    for (const label of ['t1', 't2', 't3']) {
      const turn = await turnIn(dir, label)
      turns.push(turn)
      await retention.retain('chat-a', turn)
    }
    prune(dir)

    expect(await retention.readRetainedTurnTrees('chat-a', 't1')).toEqual({
      ok: false,
      reason: 'expired'
    })
    expect(held(dir, turns[0]!.fromTree)).toBe(false)
    expect(held(dir, turns[1]!.fromTree)).toBe(true)
    expect(held(dir, turns[2]!.toTree)).toBe(true)

    await retention.deleteSession('chat-a')

    expect(turnTreeRefs(dir)).toHaveLength(1)
    expect(await retention.readRetainedTurnTrees('chat-b', 'other-chat')).toMatchObject({
      ok: true
    })
    expect(git(dir, 'for-each-ref', '--format=%(refname)', 'refs/quirky/checkpoints')).toContain(
      'refs/quirky/checkpoints/other/turn-1'
    )
  })

  it('marks expired turns again at the next turn when their cards could not be written', async () => {
    const dir = repo()
    const markCardsExpired = vi.fn(async () => {})
    markCardsExpired.mockRejectedValueOnce(new Error('disk full'))
    const retention = retentionOver(openDatabase(), { limit: 1, markCardsExpired })
    const turn = await turnIn(dir, 'same-trees')
    await retention.retain('chat-a', { ...turn, turnId: 't1' })

    expect(await retention.retain('chat-a', { ...turn, turnId: 't2' })).toBe(true)
    expect(await retention.retain('chat-a', { ...turn, turnId: 't3' })).toBe(true)

    expect(markCardsExpired.mock.calls).toEqual([
      ['chat-a', ['t1']],
      ['chat-a', ['t1', 't2']]
    ])
    expect(await retention.readRetainedTurnTrees('chat-a', 't1')).toEqual({
      ok: false,
      reason: 'expired'
    })
  })

  it('keeps 50 turns per chat unless told otherwise', async () => {
    const dir = repo()
    const retention = retentionOver(openDatabase())
    const turn = await turnIn(dir, 'same-trees')
    for (let index = 0; index < 51; index += 1) {
      await retention.retain('chat-a', { ...turn, turnId: `t${index}` })
    }

    expect(turnTreeRefs(dir)).toHaveLength(50)
  })

  it('reports the folder and prefix of a turn that ran below the repository top', async () => {
    const dir = repo()
    const nested = join(dir, 'packages', 'web')
    mkdirSync(nested, { recursive: true })
    const retention = retentionOver(openDatabase())
    const turn = await turnIn(nested, 't1')
    await retention.retain('chat-a', turn)

    const trees = await retention.readRetainedTurnTrees('chat-a', 't1')

    expect(trees).toMatchObject({ ok: true, folder: nested, prefix: 'packages/web/' })
    expect(git(dir, 'show', `${turn.toTree}:packages/web/work.txt`)).toBe('t1 after\n')
  })

  it('holds a linked worktree turn in the shared repository and still deletes it once the worktree is gone', async () => {
    const dir = repo()
    const linked = join(folder('quirky-turn-trees-linked-'), 'wt')
    git(dir, 'worktree', 'add', '--quiet', linked, '-b', 'side')
    const retention = retentionOver(openDatabase())
    const turn = await turnIn(linked, 't1')
    await retention.retain('chat-a', turn)
    prune(dir)
    expect(held(dir, turn.fromTree)).toBe(true)

    git(dir, 'worktree', 'remove', '--force', linked)
    expect(await retention.readRetainedTurnTrees('chat-a', 't1')).toEqual({
      ok: false,
      reason: 'repo-missing'
    })
    await retention.deleteSession('chat-a')

    expect(turnTreeRefs(dir)).toEqual([])
  })

  it('retries a deletion while the repository is missing', async () => {
    const dir = repo()
    const retention = retentionOver(openDatabase(), { retryDelaysMs: [50, 50, 50, 50, 50, 50] })
    await retention.retain('chat-a', await turnIn(dir, 't1'))
    const away = `${dir}-away`
    temps.push(away)
    renameSync(dir, away)

    await retention.deleteSession('chat-a')
    renameSync(away, dir)

    await vi.waitFor(() => expect(turnTreeRefs(dir)).toEqual([]), { timeout: 5_000 })
  })

  it('retries a deletion while another git process holds the refs', async () => {
    const dir = repo()
    const retention = retentionOver(openDatabase(), { retryDelaysMs: [100, 100, 100, 100, 100] })
    await retention.retain('chat-a', await turnIn(dir, 't1'))
    const [ref] = turnTreeRefs(dir)
    const lock = join(dir, '.git', `${ref}.lock`)
    writeFileSync(lock, '')

    await retention.deleteSession('chat-a')
    expect(turnTreeRefs(dir)).toHaveLength(1)
    rmSync(lock)

    await vi.waitFor(() => expect(turnTreeRefs(dir)).toEqual([]), { timeout: 5_000 })
  })

  it('finishes a deletion an earlier run of the host could not', async () => {
    const dir = repo()
    const database = openDatabase()
    const earlier = retentionOver(database, { retryDelaysMs: [] })
    await earlier.retain('chat-a', await turnIn(dir, 't1'))
    const away = `${dir}-away`
    temps.push(away)
    renameSync(dir, away)
    await earlier.deleteSession('chat-a')
    renameSync(away, dir)

    await retentionOver(database).drainPendingDeletes()

    expect(turnTreeRefs(dir)).toEqual([])
  })

  it('holds nothing for a chat that was deleted while its turn was ending', async () => {
    const dir = repo()
    const retention = retentionOver(openDatabase())
    const turn = await turnIn(dir, 't1')
    await retention.deleteSession('chat-a')

    expect(await retention.retain('chat-a', turn)).toBe(false)
    expect(turnTreeRefs(dir)).toEqual([])
  })

  it('reports that a turn could not be held rather than throwing', async () => {
    const retention = retentionOver(openDatabase())
    const plain = folder('quirky-turn-trees-plain-')

    expect(
      await retention.retain('chat-a', {
        turnId: 't1',
        cwd: plain,
        fromTree: 'a'.repeat(40),
        toTree: 'b'.repeat(40)
      })
    ).toBe(false)
  })
})

describe('the snapshots of a chat being purged', () => {
  /** One held turn, and the purge of its chat begun by a run of the host that then stops. */
  async function purgeBegun() {
    const dir = repo()
    const database = openDatabase()
    const chats = new Set(['chat-a'])
    const chatExists = (sessionId: string): boolean => chats.has(sessionId)
    const earlier = retentionOver(database, { chatExists })
    await earlier.retain('chat-a', await turnIn(dir, 't1'))
    await earlier.deleteSession('chat-a')
    const restart = (forgetChatNotes: (sessionId: string) => Promise<void> = async () => {}) =>
      retentionOver(database, { chatExists, forgetChatNotes })
    return { dir, chats, earlier, restart }
  }

  it('are kept while the chat is still there, over a restart too', async () => {
    const { dir, earlier, restart } = await purgeBegun()
    const next = restart()

    await next.drainPendingDeletes()

    expect(turnTreeRefs(dir)).toHaveLength(1)
    expect(await next.readRetainedTurnTrees('chat-a', 't1')).toMatchObject({ ok: true })
    expect(await earlier.retain('chat-a', await turnIn(dir, 't2'))).toBe(true)
  })

  it('are dropped on the next start when the chat went before they could be', async () => {
    const { dir, chats, restart } = await purgeBegun()
    chats.delete('chat-a')
    const next = restart()

    await next.drainPendingDeletes()

    expect(turnTreeRefs(dir)).toEqual([])
    expect(await next.readRetainedTurnTrees('chat-a', 't1')).toEqual({
      ok: false,
      reason: 'not-retained'
    })
  })

  it('leave the purge noted until the rest of what the chat left is gone', async () => {
    const { chats, restart } = await purgeBegun()
    chats.delete('chat-a')
    const forgetChatNotes = vi.fn(async () => {})
    await restart(async () => {
      throw new Error('another git process holds the refs')
    }).drainPendingDeletes()

    await restart(forgetChatNotes).drainPendingDeletes()
    expect(forgetChatNotes).toHaveBeenCalledWith('chat-a')
  })

  it('are not dropped by a purge a start has already found abandoned', async () => {
    const { dir, chats, restart } = await purgeBegun()
    await restart().drainPendingDeletes()
    chats.delete('chat-a')

    await restart().drainPendingDeletes()

    expect(turnTreeRefs(dir)).toHaveLength(1)
  })
})
