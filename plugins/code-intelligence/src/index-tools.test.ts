import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import { indexedWorkspace } from './fixtures/indexed-workspace'
import { SAMPLE_WORKSPACE } from './fixtures/sample-workspace'
import type { IndexContext } from './refresh/index-context'

const pageResult = z.object({
  ok: z.literal(true),
  value: z.object({ items: z.array(z.record(z.string(), z.json())), cursor: z.string().nullable() })
})

const setup = (files: Record<string, string> = SAMPLE_WORKSPACE) => indexedWorkspace(files)

it('reads a file with its names resolved', async () => {
  const { call, refresh } = setup()
  const generationId = await refresh()
  const modules = pageResult.parse(await call('list_modules', { generationId, limit: 4 })).value
  expect(modules.items.map(({ path }) => path)).toEqual([
    'src/alias/index.ts',
    'src/format.ts',
    'src/index.ts',
    'src/main.ts'
  ])
  const rest = pageResult.parse(
    await call('list_modules', { generationId, cursor: modules.cursor })
  ).value
  expect(rest.items.map(({ path }) => path)).toEqual(['src/start.test.ts', 'src/store.ts'])
  expect(rest.cursor).toBeNull()

  const calls = await call('read_module', { generationId, path: 'src/main.ts', section: 'calls' })
  expect(pageResult.parse(calls).value.items).toMatchObject([
    { owner: 'start', target: { to: 'symbol', path: 'src/store.ts', symbol: 'load' } },
    { owner: 'start', target: { to: 'symbol', path: 'src/format.ts', symbol: 'format' } },
    { owner: 'start', target: { to: 'unresolved', reason: 'module_not_found' } }
  ])
  const tests = await call('read_module', {
    generationId,
    path: 'src/start.test.ts',
    section: 'tests'
  })
  expect(pageResult.parse(tests).value.items).toMatchObject([{ kind: 'case', certain: true }])
})

it('pages a long section without losing or repeating a row', async () => {
  const count = 600
  const text = Array.from({ length: count }, (_, at) => `run(${at})`).join('\n')
  const { call, refresh } = setup({ 'long.ts': text })
  const generationId = await refresh()
  const seen: unknown[] = []
  let cursor: string | null = null
  let pages = 0
  do {
    const { value } = pageResult.parse(
      await call('read_module', {
        generationId,
        path: 'long.ts',
        section: 'calls',
        ...(cursor === null ? {} : { cursor })
      })
    )
    seen.push(...value.items.map(({ index }) => index))
    cursor = value.cursor
    pages += 1
  } while (cursor !== null)
  expect(pages).toBeGreaterThan(1)
  expect(seen).toEqual(Array.from({ length: count }, (_, at) => at))
})

it('stops answering for a generation once it was replaced', async () => {
  const { host, call, refresh } = setup()
  const old = await refresh()
  host.state.disk.set('src/format.ts', 'export const format = 1')
  const read = { path: 'src/main.ts', section: 'calls' }
  const next = await refresh()
  expect(await call('read_module', { ...read, generationId: old })).toMatchObject({
    ok: false,
    code: 'generation_unavailable'
  })
  expect(await call('read_module', { ...read, generationId: next })).toMatchObject({ ok: true })
  expect(await call('read_module', { ...read, generationId: next, path: 'gone.ts' })).toMatchObject(
    { ok: false, code: 'module_not_indexed' }
  )
})

it('answers only the project the host checked for this caller', async () => {
  const { directory, host, run } = setup()
  const list = { method: 'list', projectKey: host.projectKey }
  const catalog = z
    .object({ tools: z.array(z.object({ name: z.string() })) })
    .parse(await run(list))
  expect(catalog.tools.map(({ name }) => name)).toEqual([
    'refresh_index',
    'index_status',
    'cancel_refresh',
    'list_modules',
    'read_module',
    'trace_flow',
    'change_impact',
    'compare_behavior',
    'analyze_failure',
    'suggest_checks',
    'request_observations',
    'import_observations',
    'observation_status',
    'read_observations',
    'match_observations',
    'stop_observations',
    'erase_observations',
    'list_scenarios',
    'trace_requirements',
    'propose_mapping',
    'find_verification_gaps',
    'find_behavior_drift',
    'cited_summary'
  ])
  const context = host.context(directory)
  expect(await run(list, host.context(directory, 'avatar'))).toEqual(await run(list))
  await expect(run(list, host.context(directory, 'plugin'))).rejects.toThrow('scope_denied')
  await expect(run({ ...list, projectKey: 'project:p2' })).rejects.toThrow('scope_denied')
  const both = { kind: 'desktop' as const, subject: 'test', projectKeys: ['project:p1', 'x'] }
  await expect(run(list, { ...context, invocation: both })).rejects.toThrow('scope_denied')
  await expect(
    run({ method: 'call', projectKey: host.projectKey, name: 'drop', input: {} })
  ).rejects.toThrow('scope_denied')
})

it('removes everything about a project as soon as its grant is gone', async () => {
  const { directory, host, call, refresh } = setup()
  const generationId = await refresh()
  host.state.granted = false
  await expect(call('list_modules', { generationId })).rejects.toThrow('scope_denied')
  const db = new DatabaseSync(join(directory, 'code-intelligence.db'), { readOnly: true })
  onTestFinished(() => db.close())
  for (const table of [
    'partitions',
    'shards',
    'modules',
    'link_keys',
    'contracts',
    'review_contexts'
  ]) {
    expect(db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get()).toEqual({ total: 0 })
  }
})

it('stops answering for a workspace that moved to another granted project', async () => {
  const { directory, host, run, refresh } = setup()
  const generationId = await refresh()
  const context = host.context(directory)
  const moved: IndexContext = {
    ...context,
    projects: {
      catalog: async () => {
        const catalog = await context.projects.catalog()
        const other = { id: 'p2', displayName: 'Other', sourceRepoIds: ['r1'] }
        return {
          ...catalog,
          approved: [...catalog.approved, 'project:p2'],
          projects: [...catalog.projects, other],
          worktrees: catalog.worktrees.map((tree) => ({ ...tree, projectId: other.id }))
        }
      }
    }
  }
  const { projectKey } = host
  const list = { method: 'call', projectKey, name: 'list_modules', input: { generationId } }
  expect(await run(list)).toMatchObject({ ok: true })
  expect(await run(list, moved)).toMatchObject({ ok: false, code: 'generation_unavailable' })
})

const BUFFER = { relativePath: 'src/main.ts', version: 'buffer-1', content: '' }

it.each([
  ['refresh_index', { operationId: 'short', workspaceId: 'worktree:w1' }],
  ['refresh_index', { operationId: 'operation-1', workspaceId: '/etc' }],
  ['index_status', { workspaceId: 'worktree:w1', tree: 'base' }],
  ['index_status', { workspaceId: 'worktree:w1', base: 'a'.repeat(40) }],
  ['index_status', { workspaceId: 'worktree:w1', within: '../other' }],
  ['index_status', { workspaceId: 'worktree:w1', within: 'src/../../other' }],
  ['index_status', { workspaceId: 'worktree:w1', within: '.' }],
  ['index_status', { workspaceId: 'worktree:w1', within: 'src/.GIT' }],
  ['index_status', { workspaceId: 'worktree:w1', tree: 'head', overlays: [BUFFER] }],
  ['index_status', { workspaceId: 'worktree:w1', overlays: [BUFFER, BUFFER] }],
  ['read_module', { generationId: 'x', path: 'src/main.ts', section: 'calls' }],
  ['trace_flow', { index: { workspaceId: 'worktree:w1' }, start: { path: '../main.ts' } }],
  [
    'change_impact',
    {
      index: { workspaceId: 'worktree:w1' },
      start: { transport: 'plugin-request', name: 'no-provider' }
    }
  ],
  ['compare_behavior', { after: { workspaceId: 'worktree:w1' } }],
  [
    'compare_behavior',
    {
      before: { workspaceId: 'worktree:w1' },
      after: { workspaceId: 'worktree:w1' },
      paths: ['../main.ts']
    }
  ],
  [
    'analyze_failure',
    {
      index: { workspaceId: 'worktree:w1' },
      start: { path: 'src/main.ts' },
      target: { path: 'src/main.ts', symbol: 'start' }
    }
  ],
  [
    'suggest_checks',
    {
      index: { workspaceId: 'worktree:w1' },
      start: { path: 'src/main.ts', symbol: 'start' },
      target: { path: 'src/main.ts', symbol: 'start' },
      fault: 'timeout',
      command: 'npm test'
    }
  ],
  [
    'request_observations',
    {
      binding: {
        workspaceId: 'worktree:w1',
        source: '/usr/local/bin/catalog',
        environment: 'ci',
        run: 'ci-1',
        build: { kind: 'commit', digest: 'a'.repeat(40) }
      }
    }
  ],
  [
    'import_observations',
    { approvalId: 'a'.repeat(32), export: { relativePath: '../traces/run.json' } }
  ],
  [
    'import_observations',
    { approvalId: 'a'.repeat(32), export: { url: 'https://example.com/run.json' } }
  ],
  ['read_observations', { approvalId: 'a'.repeat(32), limit: 201 }],
  ['erase_observations', {}]
])('refuses %s with input %j', async (name, input) => {
  const { host, call } = setup()
  expect(await call(name, input)).toMatchObject({ ok: false, code: 'invalid_argument' })
  expect(host.state.opened).toBe(0)
})
