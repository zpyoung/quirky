import { expect, it } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { projectCatalog } from '../../shared/plugins/project-catalog'
import { authorizeSource } from './plugin-source-identity'
import { readProjectGrants } from './plugin-project-scopes'
import { PluginWorkflows } from './plugin-workflows'

function notebook(grants: string[]) {
  const pluginKey = 'lab.notebook'
  const manifest = pluginManifestSchema.parse({
    manifestVersion: 1,
    pluginApi: 2,
    publisher: 'lab',
    id: 'notebook',
    name: 'Notebook',
    version: '1.0.0',
    main: 'worker.mjs',
    engines: { quirky: '>=2.0.0' },
    requires: { commands: 1, projects: 1, profile: 1 },
    capabilities: [{ kind: 'projects:read' }, { kind: 'profile:own' }],
    contributes: { commands: [{ id: 'index', title: 'Index notes' }] }
  })
  const result = authorizeSource(
    {
      manifest,
      pluginKey,
      rootDir: '/notebook',
      isDev: false,
      generation: 'generation-one',
      contentHash: null,
      consentFingerprint: ''
    },
    'installed',
    {
      projectId: 'implicit',
      projectGrants: readProjectGrants(JSON.stringify({ [pluginKey]: grants }))
    }
  )
  if ('error' in result) {
    throw new Error(result.error)
  }
  return result
}

it('requires explicit host grants and binds consent to the canonical set', () => {
  expect(() => notebook([])).toThrow(/explicit project grants/)
  expect(() => notebook(['*'])).toThrow(/explicit project grants/)
  const a = notebook(['folder:a', 'project:b'])
  expect(notebook(['project:b', 'folder:a', 'folder:a']).consentFingerprint).toBe(
    a.consentFingerprint
  )
  expect(notebook(['project:b']).consentFingerprint).not.toBe(a.consentFingerprint)
})

it('projects the approved catalog, including siblings and ancestors, and fences a pending call', async () => {
  const plugin = notebook(['project:a', 'folder:f', 'project:detached'])
  let enabled = true
  const catalog = {
    projects: [
      { id: 'a', displayName: 'A', sourceRepoIds: ['r'] },
      { id: 'b', displayName: 'B', sourceRepoIds: ['s'] }
    ],
    repos: [
      { id: 'r', projectGroupId: 'g' },
      { id: 's', projectGroupId: 'hidden' }
    ],
    groups: [
      { id: 'g', name: 'Project', parentGroupId: 'parent' },
      { id: 'parent', name: 'Company', parentGroupId: null },
      { id: 'hidden', name: 'Private', parentGroupId: null }
    ],
    folders: [
      { id: 'f', name: 'Notes', projectGroupId: 'g', folderPath: '/private' },
      { id: 'private', name: 'Private', projectGroupId: 'hidden' }
    ],
    worktrees: [
      { id: 'first', repoId: 'r', projectId: 'a' },
      { id: 'second', repoId: 'r', projectId: null },
      { id: 'other', repoId: 's', projectId: 'b' }
    ]
  }
  const runtime = new PluginWorkflows(
    '/profile',
    undefined,
    async () => undefined,
    () => enabled,
    async () => {},
    async () => catalog
  )
  try {
    runtime.reconcile([plugin])
    const call = runtime.bind(plugin)
    const visible = projectCatalog.parse(await call('projects.catalog', {}))
    expect(visible.projects.map((p) => p.id)).toEqual(['a'])
    expect(visible.groups.map((g) => g.id)).toEqual(['g', 'parent'])
    expect(visible.folders).toEqual([{ id: 'f', name: 'Notes', projectGroupId: 'g' }])
    expect(visible.worktrees.map((w) => w.id)).toEqual(['first', 'second'])
    expect(visible.detached).toEqual(['project:detached'])
    expect(await call('profile.directory', {})).toEqual({
      path: '/profile/plugin-data/lab.notebook',
      generation: 'generation-one'
    })
    const pending = call('projects.catalog', {})
    enabled = false
    await expect(pending).rejects.toThrow('stale_generation')
    await expect(call('profile.directory', {})).rejects.toThrow('stale_generation')
    enabled = true
    runtime.reconcile([{ ...plugin, generation: 'two' }])
    await expect(call('projects.catalog', {})).rejects.toThrow('stale_generation')
  } finally {
    runtime.close()
  }
})
