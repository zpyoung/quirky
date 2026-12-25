import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../shared/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalItemIdentity,
  AgentJournalToolCallItem,
  AgentJournalTurnScope
} from '../../../shared/agent-session-journal-types'
import { agentJournalTurnBody } from '../../../shared/agent-session-turn-record'
import { pluginAgentId } from '../../../shared/plugins/plugin-agent-id'
import type { TurnChangesWriter } from '../../../shared/turn-changes-review'
import { codexItemBody } from '../../codex/codex-structured-item-translation'
import { snapshotWorkspaceTree } from '../../git/turn-tree-snapshot'
import { JournalHostDatabase } from '../agent-session-journal/journal-host-database'
import type { JournalItemLinkageVisitor } from '../agent-session-journal/journal-store-contracts'
import {
  StructuredAgentSessionTurnObserver,
  type TurnObserverJournal,
  type TurnObserverWorkspace
} from './structured-agent-session-turn-observer'
import { TurnReviewRecorder } from '../turn-review/snapshots/turn-review-recorder'
import type { FileEdits } from '../../pi/harness-bridge/edit-versions'
import { createReviewWithUndo } from '../turn-review/undo/turn-undo-card'
import { TurnTreeRetention } from '../turn-review/snapshots/turn-tree-retention'
import { TURN_WRITER_SAMPLE_MS } from '../turn-review/snapshots/turn-writer-watch'

const SESSION = 'session-1'

type Row = {
  body: AgentJournalItemBody
  sequence: number
  turnScope: AgentJournalTurnScope
  agentId?: string
}

class FakeJournal implements TurnObserverJournal {
  readonly rows = new Map<string, Row>()
  epoch = 'epoch-1'
  last = 0

  cursor = () => ({ epoch: this.epoch, sequence: this.last })

  itemBody = (itemId: string) => this.rows.get(itemId)?.body ?? null

  visitItemsWithLinkage = (visit: JournalItemLinkageVisitor): void => {
    for (const [itemId, row] of this.rows) {
      visit(itemId, row.sequence, row.body, {
        turnScope: row.turnScope,
        ...(row.agentId ? { agentId: row.agentId } : {})
      })
    }
  }

  appendItem = async (
    identity: AgentJournalItemIdentity,
    body: AgentJournalItemBody,
    options: { fence: number; turnScope: AgentJournalTurnScope }
  ) => {
    this.put(agentJournalItemKey(identity), body, options.turnScope)
  }

  put(itemId: string, body: AgentJournalItemBody, turnScope: AgentJournalTurnScope): void {
    this.last += 1
    const held = this.rows.get(itemId)
    this.rows.set(itemId, { body, turnScope, sequence: held?.sequence ?? this.last })
  }

  turn(
    turnId: string,
    state: 'running' | 'completed',
    opener: { userItemId?: string; startedBy?: 'agent' } = {}
  ): void {
    this.put(
      `turn-item-${turnId}`,
      agentJournalTurnBody({
        turnId,
        state,
        userItemId: 'user',
        ...opener,
        startedAt: 1,
        ...(state === 'completed' ? { completedAt: 2, outcome: 'success' } : {})
      }),
      { kind: 'thread' }
    )
  }

  item(key: string, turnId: string, body: AgentJournalItemBody): void {
    this.put(key, body, { kind: 'turn', turnItemId: `turn-item-${turnId}` })
  }

  tool(key: string, turnId: string, call: Omit<AgentJournalToolCallItem, 'kind' | 'callId'>): void {
    this.item(key, turnId, { kind: 'tool-call', callId: key, ...call })
  }

  bodiesOfKind(kind: string): AgentJournalItemBody[] {
    return [...this.rows.values()].map((row) => row.body).filter((body) => body.kind === kind)
  }
}

describe('turn observer', () => {
  const temps: string[] = []

  afterEach(() => {
    for (const path of temps.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  function folder(prefix: string): string {
    const path = mkdtempSync(join(tmpdir(), prefix))
    temps.push(path)
    return path
  }

  function repo(): { dir: string; git: (...args: string[]) => string } {
    const dir = folder('quirky-turn-observer-')
    const git = (...args: string[]): string =>
      execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
    git('init', '--quiet')
    git('config', 'user.name', 'Quirky Test')
    git('config', 'user.email', 'quirky@example.test')
    writeFileSync(join(dir, 'app.ts'), 'one\n')
    git('add', 'app.ts')
    git('commit', '--quiet', '-m', 'base')
    return { dir, git }
  }

  function observerFor(workspace: TurnObserverWorkspace | null) {
    const warn = vi.fn()
    const observer = new StructuredAgentSessionTurnObserver({
      workspace: async () => workspace,
      fence: () => 1,
      logger: { warn, error: vi.fn() }
    })
    return { observer, warn }
  }

  function startedJournal(observer: StructuredAgentSessionTurnObserver): FakeJournal {
    const journal = new FakeJournal()
    journal.put('submission', { kind: 'status', text: 'hello', tone: 'muted' }, { kind: 'thread' })
    observer.observe(SESSION, journal)
    return journal
  }

  it('records a git-tree change between the turn start and end, with both trees', async () => {
    const { dir } = repo()
    const { observer } = observerFor({ directory: dir, kind: 'git-worktree' })
    const journal = startedJournal(observer)

    journal.turn('t1', 'running')
    observer.observe(SESSION, journal)
    await observer.idle()
    writeFileSync(join(dir, 'app.ts'), 'one\ntwo\n')
    writeFileSync(join(dir, 'fresh.ts'), 'x\n')
    journal.tool('shell-1', 't1', {
      name: 'Bash',
      input: { command: 'node generate.js' },
      state: 'completed'
    })
    journal.turn('t1', 'completed')
    observer.observe(SESSION, journal)
    await observer.idle()

    const [changes] = journal.bodiesOfKind('turn-changes')
    expect(changes).toMatchObject({
      kind: 'turn-changes',
      turnId: 't1',
      source: 'git-tree',
      files: [
        { path: 'app.ts', status: 'modified', added: 1, removed: 0 },
        { path: 'fresh.ts', status: 'added', added: 1, removed: 0 }
      ]
    })
    expect(changes).toHaveProperty('fromTree')
    expect(changes).toHaveProperty('toTree')
    expect(
      journal.rows.get(
        agentJournalItemKey({ provider: 'quirky', clientMessageId: 'turn-changes:t1' })
      )?.turnScope
    ).toEqual({
      kind: 'turn',
      turnItemId: 'turn-item-t1'
    })
  })

  it('lists nothing for a read-only turn while another session commits into the worktree', async () => {
    const { dir, git } = repo()
    const { observer } = observerFor({ directory: dir, kind: 'git-worktree' })
    const journal = startedJournal(observer)

    journal.turn('t1', 'running')
    observer.observe(SESSION, journal)
    await observer.idle()
    journal.tool('shell-1', 't1', {
      name: 'Bash',
      input: { command: 'git status --short 2>&1 | head -20' },
      state: 'completed'
    })
    writeFileSync(join(dir, 'theirs.ts'), 'merged\n')
    git('add', 'theirs.ts')
    git('commit', '--quiet', '-m', 'other session')
    writeFileSync(join(dir, 'app.ts'), 'their uncommitted edit\n')
    journal.turn('t1', 'completed')
    observer.observe(SESSION, journal)
    await observer.idle()

    expect(journal.bodiesOfKind('turn-changes')).toEqual([])
  })

  it('takes no tool of Quirky’s own Pi extension for one that may have written a file', async () => {
    const { dir } = repo()
    const { observer } = observerFor({ directory: dir, kind: 'git-worktree' })
    const journal = startedJournal(observer)

    journal.turn('t1', 'running')
    observer.observe(SESSION, journal)
    await observer.idle()
    for (const name of [
      'quirky_references',
      'quirky_diagnostics',
      'quirky_change_impact',
      'quirky_trace_flow',
      'project_knowledge',
      'quirky_recall_output',
      'quirky_find_tools',
      'quirky__issues__list',
      'present'
    ]) {
      journal.tool(name, 't1', { name, input: {}, state: 'completed' })
    }
    writeFileSync(join(dir, 'app.ts'), 'their uncommitted edit\n')
    journal.turn('t1', 'completed')
    observer.observe(SESSION, journal)
    await observer.idle()

    expect(journal.bodiesOfKind('turn-changes')).toEqual([])
  })

  it('keeps its own edits and drops files a HEAD move it did not make brought in', async () => {
    const { dir, git } = repo()
    const { observer } = observerFor({ directory: dir, kind: 'git-worktree' })
    const journal = startedJournal(observer)

    journal.turn('t1', 'running')
    observer.observe(SESSION, journal)
    await observer.idle()
    writeFileSync(join(dir, 'app.ts'), 'one\nmine\n')
    writeFileSync(join(dir, 'generated.ts'), 'mine\n')
    journal.tool('edit-1', 't1', {
      name: 'Edit',
      input: { file_path: join(dir, 'app.ts') },
      state: 'completed'
    })
    journal.tool('shell-1', 't1', {
      name: 'Bash',
      input: { command: 'node generate.js' },
      state: 'completed'
    })
    writeFileSync(join(dir, 'theirs.ts'), 'merged\n')
    git('add', 'theirs.ts')
    git('commit', '--quiet', '-m', 'other session')
    journal.turn('t1', 'completed')
    observer.observe(SESSION, journal)
    await observer.idle()

    const [changes] = journal.bodiesOfKind('turn-changes')
    expect(changes).toMatchObject({
      files: [
        { path: 'app.ts', status: 'modified' },
        { path: 'generated.ts', status: 'added' }
      ]
    })
  })

  it('writes nothing when the turn changed no file', async () => {
    const { dir } = repo()
    const { observer, warn } = observerFor({ directory: dir, kind: 'git-worktree' })
    const journal = startedJournal(observer)

    journal.turn('t1', 'running')
    observer.observe(SESSION, journal)
    await observer.idle()
    journal.turn('t1', 'completed')
    observer.observe(SESSION, journal)
    await observer.idle()

    expect(journal.bodiesOfKind('turn-changes')).toEqual([])
    expect(warn).not.toHaveBeenCalled()
  })

  it('writes nothing for a turn it saw end without seeing it start', async () => {
    const { dir } = repo()
    const { observer } = observerFor({ directory: dir, kind: 'git-worktree' })
    const journal = new FakeJournal()
    journal.turn('t1', 'running')
    observer.observe(SESSION, journal)
    writeFileSync(join(dir, 'app.ts'), 'changed\n')
    journal.turn('t1', 'completed')
    observer.observe(SESSION, journal)
    await observer.idle()

    expect(journal.bodiesOfKind('turn-changes')).toEqual([])
  })

  it('lists only edit-tool files, without trees, for a folder that is not a repository', async () => {
    const dir = folder('quirky-turn-observer-plain-')
    const { observer } = observerFor({ directory: dir, kind: 'folder' })
    const journal = startedJournal(observer)

    journal.turn('t1', 'running')
    observer.observe(SESSION, journal)
    await observer.idle()
    journal.tool('edit-1', 't1', {
      name: 'Edit',
      input: { file_path: join(dir, 'notes.md') },
      state: 'completed'
    })
    journal.tool('edit-2', 't1', {
      name: 'Write',
      input: { file_path: join(dir, 'notes.md') },
      state: 'completed'
    })
    journal.tool('failed-edit', 't1', {
      name: 'Edit',
      input: { file_path: join(dir, 'never.md') },
      state: 'failed'
    })
    journal.tool('shell-1', 't1', {
      name: 'Bash',
      input: { command: 'node rewrite-out-json.js' },
      state: 'completed'
    })
    journal.turn('t1', 'completed')
    observer.observe(SESSION, journal)
    await observer.idle()

    const [changes] = journal.bodiesOfKind('turn-changes')
    expect(changes).toEqual({
      kind: 'turn-changes',
      turnId: 't1',
      source: 'edit-tools',
      files: [{ path: 'notes.md', status: 'modified' }]
    })
    expect(changes).not.toHaveProperty('fromTree')
    expect(changes).not.toHaveProperty('toTree')
  })

  it.each([
    { kind: 'git-worktree' as const, freshStatus: 'added' },
    { kind: 'folder' as const, freshStatus: 'modified' }
  ])('lists every file of one Codex patch in a $kind', async ({ kind, freshStatus }) => {
    const dir = kind === 'folder' ? folder('quirky-turn-observer-plain-') : repo().dir
    const { observer } = observerFor({ directory: dir, kind })
    const journal = startedJournal(observer)

    journal.turn('t1', 'running')
    observer.observe(SESSION, journal)
    await observer.idle()
    writeFileSync(join(dir, 'app.ts'), 'two\n')
    writeFileSync(join(dir, 'fresh.ts'), 'x\n')
    writeFileSync(join(dir, 'theirs.ts'), 'another session\n')
    const patch = codexItemBody({
      type: 'fileChange',
      id: 'patch-1',
      status: 'completed',
      changes: [
        { path: join(dir, 'app.ts'), kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-one\n+two\n' },
        { path: join(dir, 'fresh.ts'), kind: { type: 'add' }, diff: 'x\n' }
      ]
    })
    if (!patch) {
      throw new Error('expected a file change row')
    }
    journal.item('patch-1', 't1', patch)
    journal.turn('t1', 'completed')
    observer.observe(SESSION, journal)
    await observer.idle()

    expect(journal.bodiesOfKind('turn-changes')).toMatchObject([
      {
        files: [
          { path: 'app.ts', status: 'modified' },
          { path: 'fresh.ts', status: freshStatus }
        ]
      }
    ])
  })

  it.each([
    { kind: 'git-worktree' as const, status: 'declined' },
    { kind: 'git-worktree' as const, status: 'failed' },
    { kind: 'folder' as const, status: 'declined' },
    { kind: 'folder' as const, status: 'failed' }
  ])('lists no file of a $status multi-file Codex patch in a $kind', async ({ kind, status }) => {
    const dir = kind === 'folder' ? folder('quirky-turn-observer-plain-') : repo().dir
    const { observer } = observerFor({ directory: dir, kind })
    const journal = startedJournal(observer)

    journal.turn('t1', 'running')
    observer.observe(SESSION, journal)
    await observer.idle()
    writeFileSync(join(dir, 'app.ts'), 'another session\n')
    for (const patchStatus of ['inProgress', status]) {
      const patch = codexItemBody({
        type: 'fileChange',
        id: 'patch-1',
        status: patchStatus,
        changes: [
          {
            path: join(dir, 'app.ts'),
            kind: { type: 'update' },
            diff: '@@ -1 +1 @@\n-one\n+two\n'
          },
          { path: join(dir, 'fresh.ts'), kind: { type: 'add' }, diff: 'x\n' }
        ]
      })
      if (!patch) {
        throw new Error('expected a file change row')
      }
      journal.item('patch-1', 't1', patch)
      observer.observe(SESSION, journal)
    }
    journal.turn('t1', 'completed')
    observer.observe(SESSION, journal)
    await observer.idle()

    expect(journal.bodiesOfKind('turn-changes')).toEqual([])
  })

  it('lists what changed in git beside an older diff row that only counts its files', async () => {
    const { dir } = repo()
    const { observer } = observerFor({ directory: dir, kind: 'git-worktree' })
    const journal = startedJournal(observer)

    journal.turn('t1', 'running')
    observer.observe(SESSION, journal)
    await observer.idle()
    writeFileSync(join(dir, 'app.ts'), 'two\n')
    writeFileSync(join(dir, 'fresh.ts'), 'x\n')
    journal.item('patch-1', 't1', {
      kind: 'diff',
      path: '2 files',
      patch: { head: '', byteLength: 0, digest: 'd', truncated: false }
    })
    journal.turn('t1', 'completed')
    observer.observe(SESSION, journal)
    await observer.idle()

    expect(journal.bodiesOfKind('turn-changes')).toMatchObject([
      { files: [{ path: 'app.ts' }, { path: 'fresh.ts' }] }
    ])
  })

  it('writes nothing for a plain folder whose turn edited no file', async () => {
    const dir = folder('quirky-turn-observer-plain-')
    const { observer } = observerFor({ directory: dir, kind: 'folder' })
    const journal = startedJournal(observer)

    journal.turn('t1', 'running')
    observer.observe(SESSION, journal)
    await observer.idle()
    journal.turn('t1', 'completed')
    observer.observe(SESSION, journal)
    await observer.idle()

    expect(journal.bodiesOfKind('turn-changes')).toEqual([])
  })

  it('logs a snapshot failure once for the turn, with the session id, and writes nothing', async () => {
    const warn = vi.fn()
    const observer = new StructuredAgentSessionTurnObserver({
      workspace: async () => ({ directory: '/work', kind: 'git-worktree' }),
      fence: () => 1,
      logger: { warn, error: vi.fn() },
      snapshot: async () => ({ failed: 'index.lock exists' })
    })
    const journal = startedJournal(observer)

    journal.turn('t1', 'running')
    observer.observe(SESSION, journal)
    await observer.idle()
    journal.turn('t1', 'completed')
    observer.observe(SESSION, journal)
    await observer.idle()

    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[1]).toMatchObject({ sessionId: SESSION, turnId: 't1' })
    expect(journal.bodiesOfKind('turn-changes')).toEqual([])
  })

  it('writes a running test result at call start and the final one at completion', async () => {
    const { observer } = observerFor(null)
    const journal = startedJournal(observer)

    journal.tool('call-1', 't1', {
      name: 'Bash',
      input: { command: 'pnpm test' },
      state: 'running'
    })
    observer.observe(SESSION, journal)
    await observer.idle()
    expect(journal.bodiesOfKind('test-result')).toMatchObject([
      { callId: 'call-1', state: 'running', command: 'pnpm test' }
    ])

    journal.tool('call-1', 't1', {
      name: 'Bash',
      input: { command: 'pnpm test' },
      state: 'completed',
      exitCode: 0,
      output: {
        head: `${'x\n'.repeat(100)}Tests 41 passed`,
        byteLength: 1,
        digest: 'd',
        truncated: false
      }
    })
    observer.observe(SESSION, journal)
    await observer.idle()

    expect(journal.bodiesOfKind('test-result')).toMatchObject([
      { callId: 'call-1', state: 'passed', passed: 41 }
    ])
  })

  it('writes nothing for shell calls that are not test runs', async () => {
    const { observer } = observerFor(null)
    const journal = startedJournal(observer)

    journal.tool('call-1', 't1', { name: 'Bash', input: { command: 'ls' }, state: 'completed' })
    observer.observe(SESSION, journal)
    await observer.idle()

    expect(journal.bodiesOfKind('test-result')).toEqual([])
  })

  it('does not derive from history it saw only as the first commit', async () => {
    const { observer } = observerFor(null)
    const journal = new FakeJournal()
    journal.tool('old', 't0', {
      name: 'Bash',
      input: { command: 'pytest' },
      state: 'completed',
      output: { head: '3 passed', byteLength: 1, digest: 'd', truncated: false }
    })

    observer.observe(SESSION, journal)
    await observer.idle()

    expect(journal.bodiesOfKind('test-result')).toEqual([])
  })
})

describe('turn observer for a chat whose turns can be reviewed', () => {
  const temps: string[] = []
  const databases: JournalHostDatabase[] = []

  afterEach(() => {
    vi.useRealTimers()
    for (const database of databases.splice(0)) {
      database.close()
    }
    for (const path of temps.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  function folder(prefix: string): string {
    const path = mkdtempSync(join(tmpdir(), prefix))
    temps.push(path)
    return path
  }

  function repo(): string {
    const dir = folder('quirky-turn-review-')
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir })
    git('init', '--quiet')
    git('config', 'user.name', 'Quirky Test')
    git('config', 'user.email', 'quirky@example.test')
    writeFileSync(join(dir, 'app.ts'), 'one\n')
    git('add', 'app.ts')
    git('commit', '--quiet', '-m', 'base')
    return dir
  }

  type RigOptions = {
    provider?: string
    snapshot?: typeof snapshotWorkspaceTree
    listActiveWriters?: () => Promise<TurnChangesWriter[]>
    editorSavesDuring?: (workspaceId: string, from: number, to: number) => string[]
    saved?: FileEdits[]
  }

  function rig(workspace: TurnObserverWorkspace, options: RigOptions = {}) {
    const logger = { warn: vi.fn(), error: vi.fn() }
    const database = JournalHostDatabase.open(folder('quirky-turn-review-db-'))
    databases.push(database)
    const retention = new TurnTreeRetention({
      database: () => database,
      chatExists: () => true,
      forgetChatNotes: () => {},
      markCardsExpired: async () => {},
      logger
    })
    const listActiveWriters = vi.fn(options.listActiveWriters ?? (async () => []))
    const review = new TurnReviewRecorder({
      provider: () => options.provider ?? pluginAgentId('quirky.pi-bolt', 'pi-bolt'),
      workspace: async () => workspace,
      workspaceId: () => 'workspace-1',
      listActiveWriters,
      retention,
      logger,
      ...(options.snapshot ? { snapshot: options.snapshot } : {}),
      ...(options.editorSavesDuring ? { editorSavesDuring: options.editorSavesDuring } : {})
    })
    const observer = new StructuredAgentSessionTurnObserver({
      workspace: async () => workspace,
      fence: () => 1,
      logger,
      review,
      withUndo: createReviewWithUndo({ ofTurn: () => options.saved ?? [] }, () => logger)
    })
    const journal = new FakeJournal()
    journal.put('submission', { kind: 'status', text: 'hello', tone: 'muted' }, { kind: 'thread' })
    observer.observe(SESSION, journal)

    const commit = async (): Promise<void> => {
      observer.observe(SESSION, journal)
      await observer.idle()
    }
    const send = async (id: string) => review.captureStart(SESSION, id, undefined)
    /** The turn as pi opens it: naming itself until the agent echoes the send. */
    const open = async (turnId: string, sendId?: string): Promise<void> => {
      journal.turn(turnId, 'running', { userItemId: `turn-item-${turnId}` })
      await commit()
      if (sendId) {
        journal.turn(turnId, 'running', { userItemId: agentJournalSubmissionKey(sendId) })
        await commit()
      }
    }
    const end = async (
      turnId: string,
      opener: { sendId?: string; startedBy?: 'agent' } = {}
    ): Promise<void> => {
      journal.turn(turnId, 'completed', {
        userItemId: opener.sendId
          ? agentJournalSubmissionKey(opener.sendId)
          : `turn-item-${turnId}`,
        ...(opener.startedBy ? { startedBy: opener.startedBy } : {})
      })
      await commit()
    }
    const card = (turnId: string) =>
      journal.rows.get(
        agentJournalItemKey({ provider: 'quirky', clientMessageId: `turn-changes:${turnId}` })
      )?.body
    const bash = (turnId: string, command = 'node generate.js'): void =>
      journal.tool(`shell-${turnId}`, turnId, {
        name: 'bash',
        input: { command },
        state: 'completed'
      })
    return { observer, review, retention, journal, send, open, end, card, bash, listActiveWriters }
  }

  const filesOf = (body: AgentJournalItemBody | undefined) =>
    body?.kind === 'turn-changes' ? body.files.map((file) => file.path) : null

  const reviewOf = (body: AgentJournalItemBody | undefined) =>
    body?.kind === 'turn-changes' ? body.review : undefined

  it('compares from the tree taken before the send and keeps both trees', async () => {
    const dir = repo()
    const chat = rig({ directory: dir, kind: 'git-worktree' })

    await chat.send('send-1')
    // written between the dispatch and the first journal commit of the turn
    writeFileSync(join(dir, 'early.ts'), 'agent\n')
    await chat.open('t1', 'send-1')
    writeFileSync(join(dir, 'app.ts'), 'one\ntwo\n')
    chat.bash('t1')
    await chat.end('t1', { sendId: 'send-1' })

    const card = chat.card('t1')
    expect(filesOf(card)).toEqual(['app.ts', 'early.ts'])
    expect(reviewOf(card)).toEqual({ commandRan: true, otherWriters: [], reverted: [] })
    expect(await chat.retention.readRetainedTurnTrees(SESSION, 't1')).toMatchObject({
      ok: true,
      fromTree: card?.kind === 'turn-changes' ? card.fromTree : null,
      toTree: card?.kind === 'turn-changes' ? card.toTree : null
    })
  })

  it('seeds every tree of a reviewed turn from the user index, and none of another agent’s', async () => {
    const taken: unknown[] = []
    const snapshot: typeof snapshotWorkspaceTree = (cwd, options) => {
      taken.push(options)
      return snapshotWorkspaceTree(cwd, options)
    }
    const chat = rig({ directory: repo(), kind: 'git-worktree' }, { snapshot })

    await chat.send('send-1')
    await chat.open('t1', 'send-1')
    chat.bash('t1')
    await chat.end('t1', { sendId: 'send-1' })

    const seeded = { subfolder: true, seedIndex: true }
    expect(taken).toEqual([seeded, seeded, seeded])
  })

  it('is view-only when the send could not wait for its tree', async () => {
    const dir = repo()
    let calls = 0
    const chat = rig(
      { directory: dir, kind: 'git-worktree' },
      {
        snapshot: (cwd, options) => {
          calls += 1
          return calls === 1 ? new Promise(() => {}) : snapshotWorkspaceTree(cwd, options)
        }
      }
    )
    vi.useFakeTimers()
    const sent = chat.send('send-1')
    await vi.advanceTimersByTimeAsync(5_000)
    await sent
    vi.useRealTimers()

    await chat.open('t1', 'send-1')
    writeFileSync(join(dir, 'app.ts'), 'two\n')
    chat.bash('t1')
    await chat.end('t1', { sendId: 'send-1' })

    expect(reviewOf(chat.card('t1'))).toMatchObject({ viewOnly: 'snapshot-late' })
    expect(filesOf(chat.card('t1'))).toEqual(['app.ts'])
  })

  it('is view-only when the tree before the send could not be written', async () => {
    const dir = repo()
    let calls = 0
    const chat = rig(
      { directory: dir, kind: 'git-worktree' },
      {
        snapshot: async (cwd, options) => {
          calls += 1
          return calls === 1 ? { failed: 'index.lock' } : snapshotWorkspaceTree(cwd, options)
        }
      }
    )

    await chat.send('send-1')
    await chat.open('t1', 'send-1')
    writeFileSync(join(dir, 'app.ts'), 'two\n')
    chat.bash('t1')
    await chat.end('t1', { sendId: 'send-1' })

    expect(reviewOf(chat.card('t1'))).toMatchObject({ viewOnly: 'snapshot-failed' })
  })

  it('is view-only when the agent started the turn, and leaves a waiting send its tree unused', async () => {
    const dir = repo()
    const chat = rig({ directory: dir, kind: 'git-worktree' })

    await chat.send('send-1')
    await chat.open('own')
    writeFileSync(join(dir, 'own.ts'), 'own\n')
    chat.bash('own')
    await chat.end('own', { startedBy: 'agent' })
    await chat.open('t1', 'send-1')
    writeFileSync(join(dir, 'app.ts'), 'two\n')
    chat.bash('t1')
    await chat.end('t1', { sendId: 'send-1' })

    expect(reviewOf(chat.card('own'))).toMatchObject({ viewOnly: 'agent-started' })
    // the send's tree predates the agent's own turn, so reverting to it would undo that too
    expect(reviewOf(chat.card('t1'))).toMatchObject({ viewOnly: 'snapshot-late' })
    expect(filesOf(chat.card('t1'))).toEqual(['app.ts'])
  })

  it('is view-only for a send that took no tree, such as one steered into a running turn', async () => {
    const dir = repo()
    const chat = rig({ directory: dir, kind: 'git-worktree' })

    await chat.open('t1', 'steered')
    writeFileSync(join(dir, 'app.ts'), 'two\n')
    chat.bash('t1')
    await chat.end('t1', { sendId: 'steered' })

    expect(reviewOf(chat.card('t1'))).toMatchObject({ viewOnly: 'snapshot-late' })
  })

  it('never compares a turn from the tree of a send that was refused or cancelled', async () => {
    const dir = repo()
    const chat = rig({ directory: dir, kind: 'git-worktree' })

    const discard = await chat.send('cancelled')
    discard?.()
    await chat.send('refused-after-admission')
    writeFileSync(join(dir, 'mine.ts'), 'typed between the sends\n')
    await chat.send('send-2')
    await chat.open('t1', 'send-2')
    writeFileSync(join(dir, 'app.ts'), 'two\n')
    chat.bash('t1')
    await chat.end('t1', { sendId: 'send-2' })

    expect(filesOf(chat.card('t1'))).toEqual(['app.ts'])
    expect(reviewOf(chat.card('t1'))).not.toHaveProperty('viewOnly')
  })

  it('names everyone who was working at any time during the turn', async () => {
    const dir = repo()
    let working: TurnChangesWriter[] = []
    const chat = rig(
      { directory: dir, kind: 'git-worktree' },
      {
        listActiveWriters: async () => working,
        editorSavesDuring: (workspaceId) => (workspaceId === 'workspace-1' ? ['notes.md'] : [])
      }
    )

    await chat.send('send-1')
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await chat.open('t1', 'send-1')
    const before = chat.listActiveWriters.mock.calls.length
    // starts and stops again while this turn runs
    working = [{ kind: 'chat', name: 'Fix the build' }]
    await vi.advanceTimersByTimeAsync(TURN_WRITER_SAMPLE_MS)
    expect(chat.listActiveWriters.mock.calls.length).toBeGreaterThan(before)
    working = []
    writeFileSync(join(dir, 'app.ts'), 'two\n')
    chat.bash('t1')
    await chat.end('t1', { sendId: 'send-1' })

    expect(reviewOf(chat.card('t1'))?.otherWriters).toEqual([
      { kind: 'chat', name: 'Fix the build' },
      { kind: 'editor-save', name: 'notes.md' }
    ])
  })

  it('writes a card with no files when a command ran in a folder without git', async () => {
    const dir = folder('quirky-turn-review-plain-')
    const chat = rig({ directory: dir, kind: 'folder' })

    await chat.send('send-1')
    await chat.open('t1', 'send-1')
    chat.bash('t1')
    await chat.end('t1', { sendId: 'send-1' })

    expect(chat.card('t1')).toEqual({
      kind: 'turn-changes',
      turnId: 't1',
      source: 'edit-tools',
      files: [],
      review: { viewOnly: 'not-git', commandRan: true, otherWriters: [], reverted: [] }
    })
  })

  it('writes the same card for a plain folder added as a project, which records a worktree', async () => {
    const chat = rig({ directory: folder('quirky-turn-review-plain-'), kind: 'git-worktree' })

    await chat.send('send-1')
    await chat.open('t1', 'send-1')
    chat.bash('t1')
    await chat.end('t1', { sendId: 'send-1' })

    expect(chat.card('t1')).toMatchObject({
      source: 'edit-tools',
      review: { viewOnly: 'not-git', commandRan: true }
    })
  })

  it('writes no card for any other turn that changed no file', async () => {
    const plain = rig({ directory: folder('quirky-turn-review-plain-'), kind: 'folder' })
    await plain.send('send-1')
    await plain.open('t1', 'send-1')
    await plain.end('t1', { sendId: 'send-1' })

    const git = rig({ directory: repo(), kind: 'git-worktree' })
    await git.send('send-1')
    await git.open('t1', 'send-1')
    git.bash('t1')
    await git.end('t1', { sendId: 'send-1' })

    const other = rig(
      { directory: folder('quirky-turn-review-plain-'), kind: 'folder' },
      { provider: 'codex' }
    )
    await other.open('t1', 'send-1')
    other.bash('t1')
    await other.end('t1', { sendId: 'send-1' })

    expect([plain.card('t1'), git.card('t1'), other.card('t1')]).toEqual([
      undefined,
      undefined,
      undefined
    ])
  })

  it.each([
    ['nothing else', []],
    ['what only a command changed', ['app.ts']]
  ])('lists Pi’s edits of a file git ignores beside %s', async (_beside, changed) => {
    const dir = repo()
    writeFileSync(join(dir, '.gitignore'), 'out.txt\n')
    const made = { before: null, after: Buffer.from('by Pi\n') }
    const chat = rig(
      { directory: dir, kind: 'git-worktree' },
      {
        saved: [
          {
            path: 'out.txt',
            workspace: { id: 'workspace-1', root: '1:2' },
            state: 'proven',
            othersBetween: false,
            edits: [{ callId: 'call', tool: 'write', ...made }]
          }
        ]
      }
    )
    await chat.send('send-1')
    await chat.open('t1', 'send-1')
    writeFileSync(join(dir, 'out.txt'), 'by Pi\n')
    for (const path of changed) {
      writeFileSync(join(dir, path), 'two\n')
      chat.bash('t1')
    }
    await chat.end('t1', { sendId: 'send-1' })

    expect(filesOf(chat.card('t1'))).toEqual(changed.length > 0 ? changed : ['out.txt'])
    expect(reviewOf(chat.card('t1'))?.undo?.files).toEqual([{ path: 'out.txt', state: 'proven' }])
    expect(reviewOf(chat.card('t1'))?.unlisted).toBe(changed.length > 0 ? undefined : true)
  })

  it('never reverts to the tree taken as the turn opened, even if the send found no git', async () => {
    const dir = folder('quirky-turn-review-plain-')
    const chat = rig({ directory: dir, kind: 'folder' })

    await chat.send('send-1')
    execFileSync('git', ['init', '--quiet'], { cwd: dir })
    await chat.open('t1', 'send-1')
    writeFileSync(join(dir, 'app.ts'), 'one\n')
    chat.bash('t1', 'git init')
    await chat.end('t1', { sendId: 'send-1' })

    expect(reviewOf(chat.card('t1'))).toMatchObject({ viewOnly: 'not-git' })
  })

  it('lists a folder inside a repository with paths relative to it', async () => {
    const nested = join(repo(), 'packages', 'web')
    mkdirSync(nested, { recursive: true })
    const chat = rig({ directory: nested, kind: 'folder' })

    await chat.send('send-1')
    await chat.open('t1', 'send-1')
    writeFileSync(join(nested, 'page.ts'), 'page\n')
    chat.bash('t1')
    await chat.end('t1', { sendId: 'send-1' })

    expect(chat.card('t1')).toMatchObject({
      source: 'git-tree',
      files: [{ path: 'page.ts', status: 'added' }]
    })
    expect(reviewOf(chat.card('t1'))).not.toHaveProperty('viewOnly')
  })

  it('leaves another agent as it was: no send wait, no writer sampling, no review', async () => {
    const dir = repo()
    const chat = rig({ directory: dir, kind: 'git-worktree' }, { provider: 'codex' })

    expect(chat.review.captureStart(SESSION, 'send-1', undefined)).toBeNull()
    await chat.open('t1', 'send-1')
    writeFileSync(join(dir, 'app.ts'), 'two\n')
    chat.bash('t1')
    await chat.end('t1', { sendId: 'send-1' })

    expect(chat.card('t1')).not.toHaveProperty('review')
    expect(chat.listActiveWriters).not.toHaveBeenCalled()
  })

  it('offers no revert when the trees could not be kept', async () => {
    const dir = repo()
    const chat = rig({ directory: dir, kind: 'git-worktree' })

    await chat.send('send-1')
    await chat.open('t1', 'send-1')
    writeFileSync(join(dir, 'app.ts'), 'two\n')
    chat.bash('t1')
    for (const database of databases) {
      database.close()
    }
    await chat.end('t1', { sendId: 'send-1' })

    expect(reviewOf(chat.card('t1'))).toMatchObject({ viewOnly: 'snapshot-failed' })
  })
})
