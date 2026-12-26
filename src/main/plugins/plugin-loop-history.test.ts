import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page, record } from '../../shared/plugins/loop-history'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { LoopBudgetStore } from '../fork-loops/loop-budget-store'
import { closeHarnessDatabases, createHarness } from '../fork-loops/loop-driver.test-support'
import { LoopHistory } from '../fork-loops/loop-history'
import type { LoopHistoryPort } from './plugin-loop-history'
import type { ProjectIdentities } from './plugin-project-scopes'
import { authorizeSource } from './plugin-source-identity'
import { PluginWorkflows } from './plugin-workflows'

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
  closeHarnessDatabases()
})

function historyPlugin(projectScopes: string[]) {
  const manifest = pluginManifestSchema.parse({
    manifestVersion: 1,
    pluginApi: 2,
    id: 'loop-audit',
    publisher: 'lab',
    version: '1.0.0',
    name: 'Loop Audit',
    main: 'worker.mjs',
    engines: { quirky: '>=1.0.0' },
    requires: { commands: 1, projects: 1, invocation: 1, loopHistory: 1 },
    capabilities: [{ kind: 'projects:read' }, { kind: 'loopHistory:read' }],
    contributes: { commands: [{ id: 'audit', title: 'Audit', internal: true }] }
  })
  const plugin = authorizeSource(
    {
      pluginKey: 'lab.loop-audit',
      manifest,
      rootDir: '/tmp/loop-audit',
      generation: 'gen-1',
      contentHash: 'b'.repeat(64),
      consentFingerprint: 'd'.repeat(64),
      isDev: false
    },
    'installed',
    { projectId: projectScopes[0], projectGrants: { 'lab.loop-audit': projectScopes } }
  )
  if ('error' in plugin) {
    throw new Error(plugin.error)
  }
  return plugin
}

const project = (id: string, sourceRepoIds: string[]) => ({ id, displayName: id, sourceRepoIds })

const CATALOG: ProjectIdentities = {
  projects: [project('p1', ['r1', 'both']), project('p2', ['r2', 'both']), project('p3', [])],
  repos: [],
  folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
  groups: [],
  worktrees: [
    { id: 'r1::/one', repoId: 'r1', projectId: null },
    { id: 'r1::/moved', repoId: 'r1', projectId: 'p3' }
  ]
}

const SCOPES = ['project:p1', 'project:p2', 'project:p3', 'folder:notes']

async function audit(
  options: {
    scopes?: string[]
    /** Null for a host that starts no loops, such as quirkyd. */
    port?: LoopHistoryPort | null
    catalog?: () => Promise<ProjectIdentities>
    /** What the owner's settings grant now, which can be less than the plugin started with. */
    projectGrants?: () => Record<string, string[]>
  } = {}
) {
  const h = createHarness({ loop: { worktreeId: 'r1::/one' } })
  for (const [id, worktreeId] of Object.entries({
    removed: 'r1::/gone',
    moved: 'r1::/moved',
    shared: 'both::/two',
    second: 'r2::/three',
    unknown: 'r9::/four',
    folder: 'folder:notes'
  })) {
    h.store.insertLoop({ ...h.row(), id, worktreeId })
  }
  const history = new LoopHistory(h.database, new LoopBudgetStore(h.database))
  const directory = await mkdtemp(join(tmpdir(), 'quirky-loop-history-'))
  const workflows = new PluginWorkflows(
    directory,
    undefined,
    async () => null,
    () => true,
    async () => {},
    options.catalog ?? (async () => CATALOG),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      projectGrants: options.projectGrants,
      ...(options.port === null ? {} : { loopHistory: options.port ?? { reader: () => history } })
    }
  )
  const plugin = historyPlugin(options.scopes ?? SCOPES)
  workflows.reconcile([plugin])
  cleanups.push(async () => {
    workflows.close()
    await rm(directory, { recursive: true, force: true })
  })
  const call = workflows.bind(plugin)
  return {
    workflows,
    h,
    history,
    call,
    list: async (projectKey: string) =>
      page.parse(await call('loopHistory.list', { projectKey })).items.map(({ id }) => id)
  }
}

describe('loopHistory@1', () => {
  it('shows each project and folder only its own loops', async () => {
    const { call, list } = await audit()
    const lists = await Promise.all(SCOPES.map(list))
    // one worktree is there and one is gone; the moved one and the shared repo's are nobody's
    expect(lists.map((ids) => ids.length)).toEqual([2, 1, 0, 1])
    expect(new Set(lists.flat()).size).toBe(4)

    const [own] = lists[0] ?? []
    expect(
      record.parse(await call('loopHistory.read', { projectKey: 'project:p1', id: own })).id
    ).toBe(own)
    for (const projectKey of SCOPES.slice(1)) {
      await expect(call('loopHistory.read', { projectKey, id: own })).rejects.toThrow(
        'loop_not_found'
      )
    }
  })

  it('shows SSH loops only to their own project, and loses them when the row goes', async () => {
    const { call, list, h } = await audit()
    const beforeP1 = await list('project:p1')
    const beforeP2 = await list('project:p2')
    h.store.insertLoop({
      ...h.row(),
      id: 'ssh-p1',
      worktreeId: 'r1::/one',
      executionHostId: 'ssh:box'
    })
    h.store.insertLoop({
      ...h.row(),
      id: 'ssh-p2',
      worktreeId: 'r2::/three',
      executionHostId: 'ssh:box'
    })
    const afterP1 = await list('project:p1')
    const afterP2 = await list('project:p2')
    const sshP1 = afterP1.find((id) => !beforeP1.includes(id))
    const sshP2 = afterP2.find((id) => !beforeP2.includes(id))
    expect(sshP1).toBeDefined()
    expect(sshP2).toBeDefined()
    expect(afterP1).not.toContain(sshP2)
    expect(afterP2).not.toContain(sshP1)
    // an older row, written before any assessor selection existed, still reads
    expect(
      record.parse(await call('loopHistory.read', { projectKey: 'project:p2', id: sshP2 })).roles
        .judge
    ).toBeNull()
    for (const projectKey of ['project:p1', 'project:p3', 'folder:notes']) {
      await expect(call('loopHistory.read', { projectKey, id: sshP2 })).rejects.toThrow(
        'loop_not_found'
      )
    }
    await expect(call('loopHistory.read', { projectKey: 'project:p2', id: sshP1 })).rejects.toThrow(
      'loop_not_found'
    )

    h.database.connection().prepare("DELETE FROM loops WHERE id = 'ssh-p1'").run()
    expect(await list('project:p1')).not.toContain(sshP1)
    await expect(call('loopHistory.read', { projectKey: 'project:p1', id: sshP1 })).rejects.toThrow(
      'loop_not_found'
    )
  })

  it('says why it cannot answer, and never answers with an empty list', async () => {
    const projectKey = 'project:p1'
    const denied = await audit({ scopes: ['project:p2'] })
    await expect(denied.list(projectKey)).rejects.toThrow('scope_denied')

    let isLoading = false
    let load = (_catalog: ProjectIdentities): void => undefined
    const disabled = await audit({
      catalog: () =>
        new Promise((resolve) => {
          load = resolve
          isLoading = true
        })
    })
    const pending = expect(disabled.list(projectKey)).rejects.toThrow('stale_generation')
    await vi.waitFor(() => expect(isLoading).toBe(true))
    disabled.workflows.reconcile([])
    load(CATALOG)
    await pending

    const unread = await audit({
      catalog: async () => {
        throw new Error('ENOENT: no such file or directory, scandir /Users/me/work')
      }
    })
    await expect(unread.list(projectKey)).rejects.toThrow(/^catalog_unavailable$/)

    const loopless = await audit({ port: null })
    await expect(loopless.list(projectKey)).rejects.toThrow('unsupported_contract')

    const stopped = await audit({ port: { reader: () => null } })
    await expect(stopped.list(projectKey)).rejects.toThrow('loop_history_unavailable')

    const gone = await audit({ scopes: ['project:gone'] })
    await expect(gone.list('project:gone')).rejects.toThrow('project_unavailable')
  })

  it('stops as soon as the owner withdraws a project, also from a read under way', async () => {
    let granted = SCOPES
    let withdrawDuringRead = false
    const { list } = await audit({
      projectGrants: () => ({ 'lab.loop-audit': granted }),
      catalog: async () => {
        if (withdrawDuringRead) {
          granted = ['project:p2']
        }
        return CATALOG
      }
    })
    expect(await list('project:p1')).toHaveLength(2)
    withdrawDuringRead = true
    await expect(list('project:p1')).rejects.toThrow('scope_denied')
    await expect(list('folder:notes')).rejects.toThrow('scope_denied')
    expect(await list('project:p2')).toHaveLength(1)
  })
})
