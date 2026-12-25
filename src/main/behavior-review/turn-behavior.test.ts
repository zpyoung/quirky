import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentJournalTurnChangesItem } from '../../shared/agent-session-journal-v1-items'
import { PinnedSourceTrees } from '../plugins/pinned-source-trees'
import type { AnalyzerPluginHost } from './analyzed-workspace'
import { analyzerStandIn } from './analyzer-stand-in.test-fixture'
import { BEHAVIOR_ANALYZER, BehaviorReviews } from './behavior-reviews'
import { readTurnBehavior } from './turn-behavior'

const pair = { fromTree: 'a'.repeat(40), toTree: 'b'.repeat(40) }
const other = { fromTree: 'c'.repeat(40), toTree: 'd'.repeat(40) }
const reviewed = { commandRan: false, otherWriters: [], reverted: [] }
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function changes(over: Partial<AgentJournalTurnChangesItem> = {}): AgentJournalTurnChangesItem {
  return {
    kind: 'turn-changes',
    turnId: 't1',
    source: 'git-tree',
    ...pair,
    files: [{ path: 'src/client.ts', status: 'modified' }],
    review: reviewed,
    ...over
  }
}

function harness({
  body = changes(),
  answers,
  workspace = 'worktree',
  folder = '',
  repository,
  writtenAt = 40
}: {
  body?: AgentJournalTurnChangesItem | null
  answers?: Parameters<typeof analyzerStandIn>[0]
  workspace?: 'worktree' | 'folder'
  folder?: string
  repository?: string
  writtenAt?: number
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'quirky-turn-behavior-'))
  roots.push(root)
  mkdirSync(join(root, folder), { recursive: true })
  if (repository !== undefined) {
    mkdirSync(join(root, repository, '.git'))
  }
  const analyzer = analyzerStandIn(answers)
  const pins = new PinnedSourceTrees()
  const projectKey = workspace === 'folder' ? 'folder:notes' : 'project:app'
  const workspaceId = workspace === 'folder' ? 'folder:notes' : 'worktree:tree-1'
  const state = { body, expired: false, scopes: [projectKey] as string[] | undefined }
  const plugins: AnalyzerPluginHost = {
    ...analyzer.port,
    findValidPlugin: () =>
      state.scopes ? { pluginKey: BEHAVIOR_ANALYZER, projectScopes: state.scopes } : null,
    options: {
      projectCatalog: async () => ({
        projects: [{ id: 'app', displayName: 'App', sourceRepoIds: ['repo'] }],
        folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
        repos: [{ id: 'repo', projectGroupId: null }],
        worktrees: [{ id: 'tree-1', repoId: 'repo', projectId: 'app' }],
        groups: []
      }),
      sourceSnapshots: {
        resolveWorkspace: async () => ({
          path: root,
          kind: workspace === 'folder' ? 'folder' : 'git',
          remote: false
        }),
        pinnedTrees: pins
      }
    }
  }
  const reviews = new BehaviorReviews(() => plugins)
  const read = (
    asked: { pair?: typeof pair | null; start?: boolean } = {},
    reader: Parameters<BehaviorReviews['read']>[1] | null = { kind: 'desktop', subject: 'desktop' },
    host: AnalyzerPluginHost | null = plugins
  ) =>
    readTurnBehavior(
      {
        sessionId: 'chat',
        changes: async () => state.body,
        writtenAt: async () => writtenAt,
        location: () => ({
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: workspace === 'folder' ? 'folder:notes' : 'tree-1',
          workspaceKind: workspace === 'folder' ? 'folder' : 'git-worktree'
        }),
        directory: async () => join(root, folder),
        expired: async () => state.expired
      },
      { turnId: 't1', pair, start: true, retry: false, ...asked },
      { plugins: host, reviews, reader }
    )
  const settled = (asked?: Parameters<typeof read>[0]) =>
    vi.waitFor(async () => {
      const answer = await read(asked)
      expect(answer.behavior.state).not.toBe('building')
      return answer
    })
  return { analyzer, pins, state, read, settled, projectKey, workspaceId }
}

it('compares the pair the journal names and says which pair that was', async () => {
  const { analyzer, pins, settled, projectKey, workspaceId } = harness({ folder: 'web' })
  await expect(settled()).resolves.toMatchObject({
    version: 1,
    turnId: 't1',
    pair,
    behavior: { state: 'ready' }
  })
  const owner = { projectKey, workspaceId }
  const [before, after, compared] = analyzer.asked
  expect(pins.treeFor(String(before?.input.pin), owner)).toEqual({ ...owner, tree: pair.fromTree })
  expect(pins.treeFor(String(after?.input.pin), owner)).toEqual({ ...owner, tree: pair.toTree })
  expect(before?.input.within).toBe('web')
  expect(compared?.input).not.toHaveProperty('paths')
})

it.each([
  ['a repository of its own', 'folder', 'app', 'app'],
  ['a folder of one', 'folder', 'app/web', 'app'],
  ['a folder of the workspace', 'worktree', 'app/web', '']
] as const)('finds the trees of a chat in %s', async (_where, workspace, folder, repository) => {
  const { analyzer, pins, settled, projectKey, workspaceId } = harness({
    workspace,
    folder,
    repository
  })
  await expect(settled()).resolves.toMatchObject({ behavior: { state: 'ready' } })
  const [before] = analyzer.asked
  expect(before?.input.within).toBe(folder)
  const owner = { projectKey, workspaceId }
  expect(pins.treeFor(String(before?.input.pin), owner)).toEqual({
    ...owner,
    tree: pair.fromTree,
    ...(repository ? { repository } : {})
  })
})

it('starts nothing for a pair the turn no longer has, and names the one it has', async () => {
  const { analyzer, state, read } = harness()
  state.body = changes(other)
  await expect(read()).resolves.toEqual({
    version: 1,
    turnId: 't1',
    pair: other,
    behavior: { state: 'idle' }
  })
  expect(analyzer.asked).toEqual([])
})

it('says that changes were reverted when only Undo took one back', async () => {
  const undo = { files: [{ path: 'a.ts', state: 'undone' as const }] }
  const { settled } = harness({ body: changes({ review: { ...reviewed, undo } }) })
  await expect(settled()).resolves.toMatchObject({
    behavior: { summary: expect.stringContaining('Some of these changes were reverted') }
  })
})

it('names two writers and a reverted change without saying who wrote what', async () => {
  const { settled } = harness({
    body: changes({
      review: {
        commandRan: true,
        otherWriters: [
          { kind: 'chat', name: 'Fix the login' },
          { kind: 'terminal-agent', name: 'codex' }
        ],
        reverted: ['0123456789abcdef']
      }
    })
  })
  const { behavior } = await settled()
  const summary = behavior.state === 'ready' ? behavior.summary : ''
  expect(summary).toContain('It doesn’t show who made each change.')
  expect(summary).toContain('A command ran in this turn and may have made some of these changes.')
  expect(summary).toContain('Also active during the turn: Fix the login, codex.')
  expect(summary).toContain('Some of these changes were reverted after the turn.')
})

it('puts the requirements after everything it says about the turn', async () => {
  const { settled } = harness({
    answers: { find_verification_gaps: () => ({ status: 'refused', reason: 'objective_needed' }) }
  })
  const { behavior } = await settled()
  expect(behavior).toMatchObject({ requirements: { state: 'objective_needed' } })
  const lines = behavior.state === 'ready' ? behavior.summary.split('\n') : []
  expect(lines.at(-1)).toBe(
    'This workspace has several objectives. Open System Explorer to choose one.'
  )
  expect(lines.at(-2)).toContain('It doesn’t show who made each change.')
})

it.each([
  ['a reviewed turn whose snapshots aged out', changes(), true],
  ['a turn marked as expired', changes({ review: { ...reviewed, viewOnly: 'expired' } }), false],
  ['a snapshot that was never taken', changes({ toTree: undefined }), false],
  ['a turn without a card', null, false]
])('has no versions for %s', async (_name, body, expired) => {
  const { analyzer, state, read } = harness({ body })
  state.expired = expired
  await expect(read()).resolves.toMatchObject({
    behavior: { state: 'unavailable', reason: 'versions-gone' }
  })
  expect(analyzer.asked).toEqual([])
})

it('compares a folder without Git by two captures of the files the turn named', async () => {
  const capture = (generationId: string, publishedAt: number) => ({
    generationId,
    complete: true,
    publishedAt
  })
  const { analyzer, settled } = harness({
    workspace: 'folder',
    body: changes({
      source: 'edit-tools',
      fromTree: undefined,
      toTree: undefined,
      files: [
        { path: 'app/client.ts', status: 'modified' },
        { path: '/etc/hosts', status: 'modified' }
      ],
      review: { ...reviewed, viewOnly: 'not-git', commandRan: true }
    }),
    answers: {
      saved_indexes: () => ({ baseline: capture('old', 5), current: capture('new', 50) })
    }
  })
  const { pair: named, behavior } = await settled({ pair: null })
  expect(named).toBeNull()
  expect(behavior).toMatchObject({
    state: 'ready',
    review: { basis: 'folder-captures', partial: true }
  })
  expect(behavior.state === 'ready' && behavior.summary).toContain(
    'Files that only it changed aren’t included.'
  )
  expect(analyzer.asked.at(-1)?.input).toMatchObject({ paths: ['app/client.ts'] })
})

it('tells a paired device the same about a missing plugin and an ungranted project', async () => {
  const { analyzer, state, read } = harness()
  const phone = { kind: 'paired-device' as const, subject: 'phone' }
  const reason = async (...asked: Parameters<typeof read>) => {
    const { behavior } = await read(...asked)
    return behavior.state === 'unavailable' ? behavior.reason : behavior.state
  }
  state.scopes = ['project:other']
  await expect(reason()).resolves.toBe('not-granted')
  await expect(reason({}, phone)).resolves.toBe('not-enabled')
  state.scopes = undefined
  await expect(reason()).resolves.toBe('not-enabled')
  await expect(reason({}, phone)).resolves.toBe('not-enabled')
  await expect(reason({}, undefined, null)).resolves.toBe('not-enabled')

  state.scopes = ['project:app']
  await expect(reason({}, null)).resolves.toBe('not-enabled')
  state.body = changes({ toTree: undefined })
  await expect(reason({}, phone)).resolves.toBe('versions-gone')
  analyzer.check.mockRejectedValueOnce(new Error('scope_denied'))
  await expect(reason({}, phone)).resolves.toBe('not-enabled')
})
