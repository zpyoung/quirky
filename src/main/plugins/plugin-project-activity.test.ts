import { expect, it, vi } from 'vitest'
import type { ProjectActivityWindowTarget } from '../../shared/plugins/project-activity'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import {
  PluginProjectActivity,
  type ActiveSession,
  type PendingDecision
} from './plugin-project-activity'
import { authorizeSource } from './plugin-source-identity'

const PROJECT = 'project:service'
const FOLDER = 'folder:notes'

function plugin(capabilities = ['projects:read', 'projectActivity:read']) {
  const pluginKey = 'lab.home'
  const source = authorizeSource(
    {
      pluginKey,
      rootDir: '/plugin',
      isDev: false,
      contentHash: 'a'.repeat(64),
      consentFingerprint: 'c'.repeat(64),
      generation: 'gen-1',
      manifest: pluginManifestSchema.parse({
        manifestVersion: 1,
        pluginApi: 2,
        publisher: 'lab',
        id: 'home',
        name: 'Home',
        version: '1.0.0',
        main: 'worker.mjs',
        engines: { quirky: '>=1.0.0' },
        requires: {
          commands: 1,
          projects: 1,
          invocation: 1,
          ...(capabilities.includes('projectActivity:read') ? { projectActivity: 1 } : {})
        },
        capabilities: capabilities.map((kind) => ({ kind })),
        contributes: { commands: [{ id: 'show', title: 'Show', internal: true }] }
      })
    },
    'installed',
    { projectGrants: { [pluginKey]: [PROJECT, FOLDER] } }
  )
  if ('error' in source) {
    throw new Error(source.error)
  }
  return source
}

const session: ActiveSession = {
  id: 'chat-1',
  title: 'Fix login',
  agent: 'claude',
  workspaceName: 'main',
  state: 'idle',
  target: { kind: 'session', workspaceId: 'main', surface: { kind: 'chat', sessionId: 'chat-1' } }
}
const decision = (id: string, place: PendingDecision['place']): PendingDecision => ({
  id,
  title: `Question ${id}`,
  from: 'Cutover',
  since: 1,
  place
})

function activityHost() {
  const grants: Record<string, string[]> = { 'lab.home': [PROJECT, FOLDER] }
  const asked: string[][] = []
  const shown: ProjectActivityWindowTarget[] = []
  const port = {
    sessions: vi.fn(async (workspaceIds: string[]) => {
      asked.push(workspaceIds)
      return [session]
    }),
    decisions: vi.fn(() => [
      decision('plugin', { projectKey: PROJECT }),
      decision('chat', { workspaceId: 'worktree:main' }),
      decision('notes', { workspaceId: FOLDER }),
      decision('other-project', { projectKey: 'project:other' }),
      decision('other-workspace', { workspaceId: 'worktree:other' }),
      decision('nowhere', { workspaceId: null })
    ]),
    show: vi.fn((target: ProjectActivityWindowTarget) => {
      shown.push(target)
      return true
    })
  }
  const activity = new PluginProjectActivity({
    port,
    projectGrants: () => grants,
    catalog: async () => ({
      projects: [
        { id: 'service', displayName: 'Service', sourceRepoIds: ['service'] },
        { id: 'other', displayName: 'Other', sourceRepoIds: ['other'] }
      ],
      repos: [
        { id: 'service', projectGroupId: null },
        { id: 'other', projectGroupId: null }
      ],
      worktrees: [
        { id: 'main', repoId: 'service', projectId: 'service' },
        { id: 'other', repoId: 'other', projectId: 'other' }
      ],
      folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
      groups: []
    })
  })
  const caller = plugin()
  const call = (method: 'sessions' | 'decisions' | 'open', input: object, as = caller) =>
    activity.dispatch(as, `projectActivity.${method}`, input, () => {})
  const open = (kind: 'session' | 'decision', id: string, projectKey = PROJECT) =>
    call('open', { projectKey, item: { kind, id } })
  return { grants, asked, shown, port, call, open }
}

it('lists what one project or folder has, without saying where it is', async () => {
  const { asked, call } = activityHost()
  const { target: _target, ...row } = session
  expect(await call('sessions', { projectKey: PROJECT })).toEqual({ sessions: [row], total: 1 })
  expect(asked).toEqual([['worktree:main']])

  const inProject = await call('decisions', { projectKey: PROJECT })
  expect(inProject).toEqual({
    decisions: ['plugin', 'chat'].map((id) => ({
      id,
      title: `Question ${id}`,
      from: 'Cutover',
      since: 1
    })),
    total: 2
  })
  expect(await call('decisions', { projectKey: FOLDER })).toMatchObject({
    decisions: [{ id: 'notes' }],
    total: 1
  })
})

it('opens only what the project has now, on the surface that owns it', async () => {
  const { shown, port, open } = activityHost()
  expect(await open('decision', 'plugin')).toEqual({ result: 'opened' })
  expect(await open('session', 'chat-1')).toEqual({ result: 'opened' })
  expect(shown).toEqual([{ kind: 'decision', itemId: 'plugin' }, session.target])

  for (const id of ['other-project', 'other-workspace', 'nowhere', 'never']) {
    expect(await open('decision', id)).toEqual({ result: 'missing' })
  }
  port.decisions.mockReturnValue([])
  expect(await open('decision', 'plugin')).toEqual({ result: 'missing' })
  expect(shown).toHaveLength(2)

  port.show.mockReturnValue(false)
  expect(await open('session', 'chat-1')).toEqual({ result: 'unavailable' })
})

it('tells nothing once the project is taken away, even while it was being asked', async () => {
  const { grants, port, call, open } = activityHost()
  port.sessions.mockImplementation(async () => {
    grants['lab.home'] = [FOLDER]
    return [session]
  })
  await expect(call('sessions', { projectKey: PROJECT })).rejects.toThrow('scope_denied')
  await expect(call('decisions', { projectKey: PROJECT })).rejects.toThrow('scope_denied')
  await expect(open('decision', 'plugin')).rejects.toThrow('scope_denied')
  expect(port.show).not.toHaveBeenCalled()
})

it('refuses a plugin that never asked for it, and says when this host has none', async () => {
  const { port, call } = activityHost()
  await expect(
    call('decisions', { projectKey: PROJECT }, plugin(['projects:read']))
  ).rejects.toThrow('scope_denied')
  expect(port.decisions).not.toHaveBeenCalled()
  await expect(
    new PluginProjectActivity().dispatch(
      plugin(),
      'projectActivity.sessions',
      { projectKey: PROJECT },
      () => {}
    )
  ).rejects.toThrow('unsupported_contract')
})
