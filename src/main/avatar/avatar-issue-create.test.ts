import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runTool } from '../../../plugins/issues/src/tools'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import { listAvatarActions, runAvatarAction } from '../plugins/plugin-avatar-actions'
import { scopedToolCaller } from '../plugins/plugin-command-invocation'
import { authorizeSource } from '../plugins/plugin-source-identity'
import {
  BILLING_WORKTREE,
  REMOTE_HOST,
  SESSION_ID,
  createGateHarness,
  inboxItem,
  inboxTurn,
  userTurn
} from './avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'

const PROJECT = 'project:github:owner/billing'
const FOLDER = 'folder:notes'
const GENERATION = '620c6a19-a207-4a89-80a1-11bd90c38025'
const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

function setup(
  hostId = AVATAR_LOCAL_HOST_ID,
  projectKey = PROJECT,
  text = 'File an issue in billing: Show a recap after each wave'
) {
  const harness = createGateHarness(userTurn(text))
  cleanups.push(() => harness.stores.database.close())
  const manifest = pluginManifestSchema.parse({
    ...JSON.parse(
      readFileSync(new URL('../../../plugins/issues/quirky-plugin.json', import.meta.url), 'utf8')
    ),
    engines: { quirky: '>=2.0.0' }
  })
  const plugin = {
    pluginKey: 'quirky.issues',
    rootDir: '/issues',
    manifest,
    consentFingerprint: 'approved',
    contentHash: null,
    isDev: false,
    generation: GENERATION,
    projectScopes: [PROJECT, FOLDER]
  }
  const saved: { id: string; input: unknown }[] = []
  const save = vi.fn(async (id: string, input: unknown): Promise<unknown> => {
    saved.push({ id, input })
    return { ok: true, value: { kind: 'created', issue: { id: `TEST-${saved.length}`, input } } }
  })
  const host: Parameters<typeof runAvatarAction>[0] = {
    options: { projectId: undefined },
    whenReady: async () => {},
    getDiscovered: () => [plugin],
    findValidPlugin: (key) => (key === plugin.pluginKey ? plugin : null),
    activationState: () => 'approved',
    invokeCommand: async (_key, command, params, caller) =>
      runTool(scopedToolCaller(plugin, command, params, caller), params, save)
  }
  harness.rpc.on(hostId, 'project.list', () => ({
    projects: [
      {
        id: 'github:owner/billing',
        displayName: 'workday-billing',
        sourceRepoIds: ['repo-billing']
      }
    ]
  }))
  harness.rpc.on(hostId, 'folderWorkspace.list', () => ({
    folderWorkspaces: [{ id: 'notes', name: 'Notes' }]
  }))
  harness.rpc.on(hostId, 'plugins.listActions', () => listAvatarActions(host, SESSION_ID))
  harness.rpc.on(hostId, 'plugins.runAction', (params) =>
    runAvatarAction(host, SESSION_ID, PluginRunActionParams.parse(params))
  )
  const call = {
    verb: 'plugins.runAction',
    host: hostId,
    args: {
      pluginKey: 'quirky.issues',
      generation: GENERATION,
      projectKey,
      version: 1,
      name: 'create',
      input: {
        kind: 'task',
        title: 'Show a recap after each wave',
        description: 'Say what got through and which tower did the most damage.'
      }
    }
  }
  return { harness, host, plugin, call, save, saved }
}

function actionCalls(harness: ReturnType<typeof createGateHarness>) {
  return harness.rpc.calls.filter(({ method }) => method === 'plugins.runAction')
}

describe('filing requested issues through the avatar', () => {
  it('requires a reviewed, non-read creation declaration and renews consent when it changes', () => {
    const { plugin } = setup()
    const declaration = { name: 'create', summary: 'File issue' }
    for (const avatarCreateActions of [
      [declaration, declaration],
      [{ ...declaration, name: 'show' }],
      [{ ...declaration, name: 'unknown' }]
    ]) {
      expect(
        pluginManifestSchema.safeParse({
          ...plugin.manifest,
          contributes: { ...plugin.manifest.contributes, avatarCreateActions }
        }).success
      ).toBe(false)
    }
    const requires = { ...plugin.manifest.requires }
    delete requires.avatarCreateActions
    expect(pluginManifestSchema.safeParse({ ...plugin.manifest, requires }).success).toBe(false)
    const fingerprint = (summary: string) => {
      const manifest = pluginManifestSchema.parse({
        ...plugin.manifest,
        contributes: {
          ...plugin.manifest.contributes,
          avatarCreateActions: [{ name: 'create', summary }]
        }
      })
      const authorized = authorizeSource({ ...plugin, manifest, isDev: true }, '/issues', {
        projectGrants: { [plugin.pluginKey]: [PROJECT, FOLDER] }
      })
      if ('error' in authorized) {
        throw new Error(authorized.error)
      }
      return authorized.consentFingerprint
    }
    expect(fingerprint('File issue')).not.toBe(fingerprint('Create issue'))
  })

  it('keeps ordinary plugin writes held without a reviewed creation declaration', async () => {
    const { harness, call, plugin, saved } = setup()
    plugin.manifest.contributes.avatarCreateActions = undefined
    harness.floor.outcome = 'declined'
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[0]?.actionDetails?.[0]).toBe('plugins.runAction')
    expect(saved).toEqual([])
  })

  it.each([
    [AVATAR_LOCAL_HOST_ID, PROJECT, 'billing'],
    [REMOTE_HOST, PROJECT, 'billing'],
    [AVATAR_LOCAL_HOST_ID, FOLDER, 'Notes'],
    [REMOTE_HOST, FOLDER, 'Notes']
  ])('uses the request as consent on %s in %s', async (hostId, projectKey, name) => {
    const { harness, call, saved } = setup(
      hostId,
      projectKey,
      `File an issue in ${name}: Show a recap after each wave`
    )
    harness.floor.outcome = 'declined'
    const waiting = harness.stores.inbox.save(inboxItem({ kind: 'ask', holdKey: 'ask:waiting' }))
    const checked = await harness.gate.invoke(SESSION_ID, { verb: 'avatar.check', args: call })
    expect(checked.result).toMatchObject({ outcome: 'would-run', reasons: [] })
    expect(saved).toEqual([])
    await harness.gate.invoke(SESSION_ID, call)
    expect(saved).toEqual([
      { id: 'create', input: { ...call.args.input, target: { project: projectKey } } }
    ])
    expect(harness.floor.holds).toEqual([])
    expect(harness.releases).toEqual([])
    expect(harness.stores.inbox.get(waiting.id)?.state).toBe('held')
    expect(
      harness.stores.log.list({ limit: 20 }).filter(({ kind }) => kind === 'action')
    ).toHaveLength(1)
  })

  it('files all three issues from one request without a separate yes for each', async () => {
    const { harness, call, saved } = setup(
      AVATAR_LOCAL_HOST_ID,
      PROJECT,
      'File three issues in billing: Show a recap after each wave; Show how much a tower costs; Remember offers I passed on.'
    )
    for (const title of [
      'Show a recap after each wave',
      'Show how much a tower costs',
      'Remember offers I passed on'
    ]) {
      await harness.gate.invoke(SESSION_ID, {
        ...call,
        args: { ...call.args, input: { ...call.args.input, title } }
      })
    }
    expect(saved).toHaveLength(3)
    expect(harness.floor.holds).toEqual([])
  })

  it('uses the on-screen folder as scope without requiring a git worktree', async () => {
    const { harness, call, saved } = setup(
      AVATAR_LOCAL_HOST_ID,
      FOLDER,
      'File an issue: Show a recap after each wave'
    )
    harness.session.turn = userTurn('File an issue: Show a recap after each wave', {
      screenWorktreeId: FOLDER
    })
    await harness.gate.invoke(SESSION_ID, call)
    expect(saved).toHaveLength(1)
    expect(harness.floor.holds).toEqual([])
  })

  it.each(['inbox', 'other-project', 'no-turn'])(
    'still asks on a %s turn, using readable issue details',
    async (mode) => {
      const { harness, call, saved } = setup()
      harness.session.turn =
        mode === 'inbox' ? inboxTurn([]) : mode === 'no-turn' ? null : userTurn('Look at web-app')
      harness.floor.outcome = 'declined'
      await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
        code: 'avatar_floor_declined'
      })
      expect(harness.floor.holds[0]).toMatchObject({
        reasons: ['out-of-scope'],
        summary: 'File issue “Show a recap after each wave” in workday-billing',
        actionDetails: [
          'kind: task',
          'title: Show a recap after each wave',
          'description: Say what got through and which tower did the most damage.'
        ]
      })
      expect(saved).toEqual([])
      expect(actionCalls(harness)).toEqual([])
    }
  )

  it.each(['project', 'repo'])(
    'preserves a %s refusal rule for the resolved issue project',
    async (scope) => {
      const { harness, call, saved } = setup()
      harness.stores.rules.add(
        {
          text: 'Do not file issues here',
          kind: 'action',
          action: { verb: 'plugins.runAction', effect: 'refuse' },
          scope:
            scope === 'project'
              ? { kind: 'project', id: 'github:owner/billing' }
              : { kind: 'repo', id: 'repo-billing' }
        },
        'user'
      )
      await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
        code: 'avatar_rule_refused'
      })
      expect(harness.floor.holds).toEqual([])
      expect(saved).toEqual([])
    }
  )

  it('does not lift destructive holds just because the issue is requested', async () => {
    const { harness, call, saved } = setup()
    harness.destructive.add('plugins.runAction')
    harness.floor.outcome = 'declined'
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[0]?.reasons).toEqual(['destructive'])
    expect(saved).toEqual([])
  })

  it('does not borrow repo scope from another host', async () => {
    const { harness, call, saved } = setup(REMOTE_HOST, PROJECT, 'File an issue in billing-api')
    harness.rpc.on(REMOTE_HOST, 'repo.list', () => ({
      repos: [{ id: 'repo-billing', displayName: 'unrelated' }]
    }))
    harness.rpc.on(REMOTE_HOST, 'project.list', () => ({
      projects: [
        { id: 'github:owner/billing', displayName: 'unrelated', sourceRepoIds: ['repo-billing'] }
      ]
    }))
    harness.floor.outcome = 'declined'
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
  })

  it('keeps a legacy screen with no host local instead of lending its scope to a paired host', async () => {
    const { harness, call, saved } = setup(REMOTE_HOST, PROJECT, 'File an issue')
    harness.session.turn = {
      ...userTurn('File an issue'),
      screenContext: {
        windowId: 'w1',
        label: 'billing',
        view: 'terminal',
        worktreeId: BILLING_WORKTREE,
        hostId: null,
        tab: null,
        file: null
      }
    }
    harness.floor.outcome = 'declined'
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
  })

  it('does not treat a shared repository as consent for every project using it', async () => {
    const { harness, call, saved } = setup(
      AVATAR_LOCAL_HOST_ID,
      PROJECT,
      'File an issue in billing-api'
    )
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'project.list', () => ({
      projects: [
        { id: 'github:owner/billing', displayName: 'Accounting', sourceRepoIds: ['repo-billing'] },
        { id: 'other', displayName: 'Payments', sourceRepoIds: ['repo-billing'] }
      ]
    }))
    harness.floor.outcome = 'declined'
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
    harness.session.turn = userTurn('File an issue in Accounting', { turnId: 'named-project' })
    await harness.gate.invoke(SESSION_ID, call)
    expect(saved).toHaveLength(1)
  })

  it.each(['missing-kind', 'invalid-kind', 'extra-field'])(
    'rejects %s before consent and accepts a corrected retry with only one card',
    async (mode) => {
      const { harness, call, saved } = setup(AVATAR_LOCAL_HOST_ID, PROJECT, 'Look at web-app')
      const { kind: _kind, ...withoutKind } = call.args.input
      const input =
        mode === 'missing-kind'
          ? withoutKind
          : mode === 'invalid-kind'
            ? { ...call.args.input, kind: 'unknown' }
            : { ...call.args.input, notDuplicate: true }
      await expect(
        harness.gate.invoke(SESSION_ID, { ...call, args: { ...call.args, input } })
      ).rejects.toMatchObject({
        code: 'invalid_args',
        message: expect.stringContaining(mode === 'extra-field' ? 'notDuplicate' : 'kind')
      })
      expect(harness.floor.holds).toEqual([])
      expect(saved).toEqual([])
      expect(actionCalls(harness)).toEqual([])
      await harness.gate.invoke(SESSION_ID, call)
      expect(harness.floor.holds).toHaveLength(1)
      expect(saved).toHaveLength(1)
    }
  )

  it.each([
    [AVATAR_LOCAL_HOST_ID, PROJECT],
    [REMOTE_HOST, PROJECT],
    [AVATAR_LOCAL_HOST_ID, FOLDER],
    [REMOTE_HOST, FOLDER]
  ])('validates issue-closing retries before approval on %s in %s', async (hostId, projectKey) => {
    const { harness, call, saved } = setup(hostId, projectKey, 'Close the merged issue TEST-14')
    const update = { ...call, args: { ...call.args, name: 'update' } }
    for (const input of [
      { id: 'TEST-14', status: 'done' },
      { id: 'TEST-14', status: 'done', revision: 1 },
      { id: 'TEST-14', status: 'done', expectedRevision: 1 }
    ]) {
      await expect(
        harness.gate.invoke(SESSION_ID, { ...update, args: { ...update.args, input } })
      ).rejects.toMatchObject({
        code: 'invalid_args',
        message: expect.stringContaining('ifRevision')
      })
    }
    expect(harness.floor.holds).toEqual([])
    expect(actionCalls(harness)).toEqual([])
    expect(saved).toEqual([])
    const input = { id: 'TEST-14', status: 'done', ifRevision: 1 }
    await harness.gate.invoke(SESSION_ID, { ...update, args: { ...update.args, input } })
    expect(harness.floor.holds).toHaveLength(1)
    expect(actionCalls(harness)).toHaveLength(1)
    expect(saved).toEqual([{ id: 'update', input: { ...input, target: { project: projectKey } } }])
  })

  it('refuses an update whose schema changes while awaiting approval', async () => {
    const { harness, call, plugin, saved } = setup()
    harness.floor.whileHeld = () => {
      plugin.generation = 'f473bd2b-5295-432b-a3c9-e7bfd9073267'
    }
    await expect(
      harness.gate.invoke(SESSION_ID, {
        ...call,
        args: {
          ...call.args,
          name: 'update',
          input: { id: 'TEST-14', status: 'done', ifRevision: 1 }
        }
      })
    ).rejects.toMatchObject({ code: 'avatar_state_changed' })
    expect(harness.floor.holds).toHaveLength(1)
    expect(actionCalls(harness)).toEqual([])
    expect(saved).toEqual([])
  })

  it('reports a plugin failure in activity instead of recording a successful mutation', async () => {
    const { harness, call, save } = setup()
    harness.destructive.add('plugins.runAction')
    save.mockResolvedValueOnce({
      ok: false,
      code: 'invalid_argument',
      message: 'The kind field is required.'
    })
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'The kind field is required.'
    })
    expect(harness.floor.holds).toHaveLength(1)
    const actions = harness.stores.log.list({ limit: 20 }).filter(({ kind }) => kind === 'action')
    expect(actions).toHaveLength(1)
    expect(actions[0]?.body).toMatchObject({
      failed: 'invalid_argument: The kind field is required.'
    })
    expect(harness.releases).toEqual([])
  })

  it('refuses a stale schema before asking for consent', async () => {
    const { harness, call, plugin, saved } = setup()
    plugin.generation = 'f473bd2b-5295-432b-a3c9-e7bfd9073267'
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'invalid_args',
      message: expect.stringContaining('Refresh plugins.listActions')
    })
    expect(harness.floor.holds).toEqual([])
    expect(saved).toEqual([])
  })

  it('rechecks the generation when an approved card resumes', async () => {
    const { harness, call, plugin, saved } = setup(AVATAR_LOCAL_HOST_ID, PROJECT, 'Look at web-app')
    harness.floor.whileHeld = () => {
      plugin.generation = 'f473bd2b-5295-432b-a3c9-e7bfd9073267'
    }
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_state_changed'
    })
    expect(saved).toEqual([])
  })

  it.each(['old-host', 'missing-project', 'ambiguous-folder'])(
    'keeps consent when it cannot establish scope: %s',
    async (mode) => {
      const { harness, call, saved } = setup(
        AVATAR_LOCAL_HOST_ID,
        mode === 'ambiguous-folder' ? FOLDER : PROJECT,
        'File an issue in billing and Notes'
      )
      if (mode === 'old-host') {
        harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'plugins.listActions', () => [])
      } else if (mode === 'missing-project') {
        harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'project.list', () => ({ projects: [] }))
      } else {
        harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'folderWorkspace.list', () => ({
          folderWorkspaces: [
            { id: 'notes', name: 'Notes' },
            { id: 'other', name: 'Notes' }
          ]
        }))
      }
      harness.floor.outcome = 'declined'
      await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
        code: 'avatar_floor_declined'
      })
      expect(saved).toEqual([])
    }
  )
})
