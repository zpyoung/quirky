import { expect, it } from 'vitest'
import { workspaceKnowledgeProject } from './workspace-knowledge-project'

type Catalog = Parameters<typeof workspaceKnowledgeProject>[0]

const project = (id: string, ...sourceRepoIds: string[]) => ({
  id,
  displayName: `Name of ${id}`,
  sourceRepoIds
})
const catalog = (projects: ReturnType<typeof project>[], named?: string): Catalog =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a workspace's project is read from only these fields of the catalog.
  ({
    getProjects: () => projects,
    getFolderWorkspaces: () => [{ id: 'notes', name: 'Notes' }],
    getWorktreeMeta: () => (named ? { projectId: named } : undefined)
  }) as unknown as Catalog
const keyOf = (store: Catalog, workspaceId = 'repo-1::/work') =>
  workspaceKnowledgeProject(store, workspaceId)?.key ?? null

it('shares one key between the worktrees of a project, under either form of their id', () => {
  const store = catalog([project('one', 'repo-1', 'repo-2'), project('two', 'repo-3')])
  expect(keyOf(store)).toBe('project:one')
  expect(keyOf(store, 'worktree:repo-2::/other')).toBe('project:one')
  expect(keyOf(store, 'repo-3::/work')).toBe('project:two')
})

it('goes by the project a worktree names where its repository is in two', () => {
  const projects = [project('one', 'repo-1'), project('two', 'repo-1')]
  expect(keyOf(catalog(projects, 'two'))).toBe('project:two')
  expect(keyOf(catalog(projects))).toBeNull()
  expect(keyOf(catalog(projects, 'removed'))).toBeNull()
})

it('passes over a name left from before the project’s id changed', () => {
  expect(keyOf(catalog([project('github:acme', 'repo-1')], 'local-1'))).toBe('project:github:acme')
})

it('gives a folder a key of its own, and an unknown one none', () => {
  const store = catalog([project('one', 'repo-1')])
  expect(workspaceKnowledgeProject(store, 'folder:notes')).toMatchObject({
    key: 'folder:notes',
    name: 'Notes',
    repoIds: []
  })
  expect(keyOf(store, 'folder:removed')).toBeNull()
})
