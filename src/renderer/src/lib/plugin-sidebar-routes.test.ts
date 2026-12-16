import { expect, it } from 'vitest'
import { folder, repo, wt } from '@/components/sidebar/sidebar-list-golden-factories.test-fixture'
import { sidebarBindings, sidebarSection } from './plugin-sidebar-routes'

const projectKey = 'project:repo:repo'
const plugin = {
  pluginKey: 'sample.reviews',
  name: 'Reviews',
  generation: 'one',
  projectScopes: [projectKey]
}
const slot = {
  id: 'open',
  location: 'workspace',
  when: 'workspace',
  panel: 'review',
  title: 'Reviews',
  icon: 'list',
  command: 'show',
  sidebar: { command: 'projects' }
} as const
const home = folder('home', 'group')
const repository = repo('repo', 'Review')
const tree = wt(repository, 'feature')
const catalog = {
  folderWorkspaces: [home],
  projectGroups: [],
  repos: [repository],
  worktreesByRepo: { repo: [tree] }
}
const item = { resourceId: 'review-1', projectKey, title: 'Checkout', workspaceKey: 'folder:home' }

it('keeps the native click when two resources claim a home, including across plugins', () => {
  const one = sidebarSection(plugin, slot, { sidebarItems: [item] })!
  const two = sidebarSection({ ...plugin, pluginKey: 'sample.other' }, slot, {
    sidebarItems: [item]
  })!
  expect(sidebarBindings([one], catalog).get('local|folder:home')).toMatchObject({
    resourceId: 'review-1'
  })
  expect(sidebarBindings([one, two], catalog).get('local|folder:home')).toBeNull()
})

it('does not bind another host, an unapproved path or a worktree in another project', () => {
  const section = sidebarSection(plugin, slot, {
    sidebarItems: [
      { ...item, hostId: 'ssh:elsewhere' },
      { ...item, resourceId: 'path', workspaceKey: undefined, homePath: home.folderPath },
      { ...item, resourceId: 'tree', workspaceKey: `worktree:${tree.id}` }
    ]
  })!
  expect([...sidebarBindings([section], catalog).keys()]).toEqual([`local|${tree.id}`])
  const other = { ...repository, upstream: { owner: 'example', repo: 'other' } }
  expect(sidebarBindings([section], { ...catalog, repos: [other] }).size).toBe(0)
})

it('drops ungranted projects and malformed rows and refuses duplicate resource identities', () => {
  const section = sidebarSection(plugin, slot, {
    sidebarItems: [item, { ...item, projectKey: 'project:other' }, { ...item, title: 'Bad\nlabel' }]
  })
  expect(section?.items.map((row) => row.title)).toEqual(['Checkout'])
  expect(
    sidebarSection(plugin, slot, {
      sidebarItems: [item, { ...item, workspaceKey: 'folder:other' }]
    })
  ).toBeUndefined()
})
