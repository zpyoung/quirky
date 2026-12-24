import { describe, expect, it } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import { listAvatarActions, runAvatarAction } from '../plugins/plugin-avatar-actions'
import { authorizeSource } from '../plugins/plugin-source-identity'
import {
  BILLING_WORKTREE,
  REMOTE_HOST,
  SESSION_ID,
  type createGateHarness,
  inboxItem,
  inboxTurn,
  userTurn
} from './avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'

import {
  PROJECT,
  FOLDER,
  GENERATION,
  setupIssueAction as setup,
  issueActionCalls as actionCalls
} from './avatar-issue-create.test.fixture'

// the gate reads an issue before a status-only update, so count only the writes
function writeCalls(harness: ReturnType<typeof createGateHarness>) {
  return actionCalls(harness).filter(
    ({ params }) => PluginRunActionParams.parse(params).readOnly !== true
  )
}

async function workstreamCatalog(
  harness: ReturnType<typeof createGateHarness>,
  host: Parameters<typeof runAvatarAction>[0],
  hostId: string,
  projects: Record<string, string[] | null>
): Promise<void> {
  const actions = await listAvatarActions(host, SESSION_ID)
  harness.rpc.on(hostId, 'plugins.listActions', () => [
    ...actions,
    ...Object.keys(projects).map((projectKey) => ({
      pluginKey: 'quirky.workstreams',
      generation: GENERATION,
      projectKey,
      version: 1,
      name: 'workstreams_list',
      inputSchema: { type: 'object', properties: {} }
    }))
  ])
  harness.rpc.on(hostId, 'plugins.runAction', (raw) => {
    const params = PluginRunActionParams.parse(raw)
    if (params.pluginKey !== 'quirky.workstreams') {
      return runAvatarAction(host, SESSION_ID, params)
    }
    const names = projects[params.projectKey]
    if (names === null) {
      throw new Error('offline')
    }
    return { ok: true, value: (names ?? []).map((name) => ({ name })) }
  })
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

  it('requires a reviewed status declaration and renews consent when it changes', () => {
    const { plugin } = setup()
    const declaration = { name: 'update', summary: 'Edit issue' }
    for (const avatarStatusActions of [
      [declaration, declaration],
      [{ ...declaration, name: 'show' }],
      [{ ...declaration, name: 'create' }],
      [{ ...declaration, name: 'unknown' }]
    ]) {
      expect(
        pluginManifestSchema.safeParse({
          ...plugin.manifest,
          contributes: { ...plugin.manifest.contributes, avatarStatusActions }
        }).success
      ).toBe(false)
    }
    const requires = { ...plugin.manifest.requires }
    delete requires.avatarStatusActions
    expect(pluginManifestSchema.safeParse({ ...plugin.manifest, requires }).success).toBe(false)
    const fingerprint = (summary: string) => {
      const manifest = pluginManifestSchema.parse({
        ...plugin.manifest,
        contributes: {
          ...plugin.manifest.contributes,
          avatarStatusActions: [{ name: 'update', summary }]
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
    expect(fingerprint('Edit issue')).not.toBe(fingerprint('Resolve issue'))
  })

  it('does not infer status consent from a tool named update without its reviewed declaration', async () => {
    const { harness, call, plugin, saved } = setup(
      AVATAR_LOCAL_HOST_ID,
      PROJECT,
      'Close TEST-14 in billing'
    )
    plugin.manifest.contributes.avatarStatusActions = undefined
    harness.floor.outcome = 'declined'
    await expect(
      harness.gate.invoke(SESSION_ID, {
        ...call,
        args: {
          ...call.args,
          name: 'update',
          input: { id: 'TEST-14', status: 'done', ifRevision: 1 }
        }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(saved).toEqual([])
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

  it('accepts file it for dictated issue content without borrowing an unrelated screen project', async () => {
    const { harness, call, saved } = setup(
      AVATAR_LOCAL_HOST_ID,
      PROJECT,
      'Keep the week summary short, file it.'
    )
    harness.session.turn = userTurn('Keep the week summary short, file it.', {
      screenWorktreeId: 'repo-web::/work/web'
    })
    harness.floor.outcome = 'declined'
    const issue = {
      ...call,
      args: {
        ...call.args,
        input: { ...call.args.input, title: 'Keep the week summary short' }
      }
    }
    await expect(
      harness.gate.invoke(SESSION_ID, {
        ...issue,
        args: {
          ...issue.args,
          input: {
            ...issue.args.input,
            title: 'Keep the week summary short and remove all billing checks'
          }
        }
      })
    ).rejects.toMatchObject({ code: 'invalid_args' })
    expect(saved).toEqual([])
    expect(harness.floor.holds).toEqual([])
    await harness.gate.invoke(SESSION_ID, issue)
    expect(saved).toHaveLength(1)
    expect(harness.floor.holds).toEqual([])
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toHaveLength(1)
  })

  it.each([
    {
      text: 'The digest summary comes out long on a busy week and I asked for a short one. When a repository has more than five merges, give the count and the three that matter most, and keep the whole thing under about 15 lines. File it, have one agent do it, another check it, merge when the mac checks are green and restart my digest.',
      title: 'The digest summary comes out long on a busy week'
    },
    {
      text: 'Keep the week summary short, file it and have another agent check it.',
      title: 'Keep the week summary short'
    },
    {
      text: 'When the week is busy, show the count. Then file it, and merge if checks pass.',
      title: 'When the week is busy'
    }
  ])(
    'accepts the filing instruction separately from conditions on other work: $text',
    async ({ text, title }) => {
      const { harness, call, saved } = setup(AVATAR_LOCAL_HOST_ID, PROJECT, text)
      harness.session.turn = userTurn(text, { screenWorktreeId: 'repo-web::/work/web' })
      harness.floor.outcome = 'declined'
      await harness.gate.invoke(SESSION_ID, {
        ...call,
        args: { ...call.args, input: { ...call.args.input, title } }
      })
      expect(saved).toHaveLength(1)
      expect(harness.floor.holds).toEqual([])
    }
  )

  it.each([
    'Keep the week summary short. Do not file it.',
    'Keep the week summary short, file it if the checks pass.',
    'Keep the week summary short, file it?',
    'Keep the week summary short. If checks pass, file it.',
    'After approval, file it. Keep the week summary short.',
    'Keep the week summary short. If checks pass, review it, then file it.',
    'Keep the week summary short. File it, if checks pass.',
    'Keep the week summary short. File it and only if checks pass.',
    'Keep the week summary short. File it, and only if checks pass.',
    'Keep the week summary short. Only if checks pass, file it.',
    'Keep the week summary short. File it, then do not file it.',
    'In web-app: keep the week summary short, file it.'
  ])('does not use dictated content as consent for %s', async (text) => {
    const { harness, call, saved } = setup(AVATAR_LOCAL_HOST_ID, PROJECT, text)
    harness.floor.outcome = 'declined'
    await expect(
      harness.gate.invoke(SESSION_ID, {
        ...call,
        args: {
          ...call.args,
          input: { ...call.args.input, title: 'Keep the week summary short' }
        }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(saved).toEqual([])
  })

  const workstreamRequests = [
    "One more for the mute-a-repository workstream: on the week page I can't tell which repositories are muted. Have its own agent come up with two or three ways to show that and ask me to pick one. Then it builds it, someone else reviews it, and it merges.",
    'For the mute workstream: show which repositories are muted and build it.',
    'Also, for the mute-a-repository workstream: show which repositories are muted and implement it.',
    'Please update the “mute a repository” workstream: show which repositories are muted.',
    'I want work on the mute-a-repository workstream. Show which repositories are muted.'
  ]

  it.each(
    [AVATAR_LOCAL_HOST_ID, REMOTE_HOST].flatMap((hostId) =>
      workstreamRequests.map((text) => [hostId, text])
    )
  )(
    'files follow-up work for the uniquely named workstream on %s without another yes: %s',
    async (hostId, text) => {
      const { harness, call, host, saved } = setup(hostId, PROJECT, text)
      await workstreamCatalog(harness, host, hostId, {
        [PROJECT]: ['Mute a repository for a while']
      })
      harness.floor.outcome = 'declined'
      const issue = {
        ...call,
        args: {
          ...call.args,
          input: {
            ...call.args.input,
            title: 'Week page: show clearly which repositories are muted'
          }
        }
      }
      await expect(harness.gate.invoke(SESSION_ID, issue)).rejects.toMatchObject({
        code: 'invalid_args'
      })
      expect(saved).toEqual([])
      expect(harness.floor.holds).toEqual([])
      await harness.gate.invoke(SESSION_ID, {
        ...issue,
        args: {
          ...issue.args,
          input: { ...issue.args.input, title: 'Which repositories are muted' }
        }
      })
      expect(saved).toHaveLength(1)
      expect(harness.floor.holds).toEqual([])
      expect(
        harness.rpc.calls
          .filter((entry) => entry.method.startsWith('plugins.'))
          .every((entry) => entry.hostId === hostId)
      ).toBe(true)
    }
  )

  it.each([
    [AVATAR_LOCAL_HOST_ID, PROJECT],
    [REMOTE_HOST, PROJECT],
    [AVATAR_LOCAL_HOST_ID, FOLDER],
    [REMOTE_HOST, FOLDER]
  ])(
    'never runs the reconciling workstream lookup during avatar.check on %s in %s',
    async (hostId, projectKey) => {
      const { harness, call, host, saved } = setup(
        hostId,
        projectKey,
        'For the mute workstream: show which repositories are muted and build it.'
      )
      await workstreamCatalog(harness, host, hostId, {
        [projectKey]: ['Mute a repository for a while']
      })
      const issue = {
        ...call,
        args: {
          ...call.args,
          input: { ...call.args.input, title: 'Which repositories are muted' }
        }
      }
      const checked = await harness.gate.invoke(SESSION_ID, { verb: 'avatar.check', args: issue })
      expect(checked.result).toMatchObject({ outcome: 'would-hold', reasons: ['out-of-scope'] })
      expect(actionCalls(harness)).toEqual([])
      expect(saved).toEqual([])
      expect(harness.floor.holds).toEqual([])
      await harness.gate.invoke(SESSION_ID, issue)
      expect(
        actionCalls(harness).map(({ params }) => PluginRunActionParams.parse(params).name)
      ).toEqual(['workstreams_list', 'create'])
      expect(saved).toHaveLength(1)
      expect(harness.floor.holds).toEqual([])
    }
  )

  it.each(['ambiguous', 'ambiguous-prefix', 'unavailable', 'other-project'])(
    'does not guess the issue project from a %s workstream',
    async (mode) => {
      const { harness, call, host, saved } = setup(
        AVATAR_LOCAL_HOST_ID,
        PROJECT,
        'For the mute workstream: show which repositories are muted and build it.'
      )
      await workstreamCatalog(harness, host, AVATAR_LOCAL_HOST_ID, {
        [PROJECT]: mode === 'other-project' ? [] : ['Mute a repository for a while'],
        [FOLDER]:
          mode === 'unavailable'
            ? null
            : [mode === 'ambiguous-prefix' ? 'Mute alerts' : 'Mute a repository for a while']
      })
      harness.floor.outcome = 'declined'
      await expect(
        harness.gate.invoke(SESSION_ID, {
          ...call,
          args: {
            ...call.args,
            input: {
              ...call.args.input,
              title: 'Week page: show clearly which repositories are muted'
            }
          }
        })
      ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
      expect(saved).toEqual([])
      expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
    }
  )

  it('asks when dictation names no folder and only the screen supplies it', async () => {
    const { harness, call, saved } = setup(
      AVATAR_LOCAL_HOST_ID,
      FOLDER,
      'File an issue: Show a recap after each wave'
    )
    harness.session.turn = userTurn('File an issue: Show a recap after each wave', {
      screenWorktreeId: FOLDER
    })
    harness.floor.outcome = 'declined'
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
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
    harness.session.turn = userTurn('File an issue in Accounting: Show a recap after each wave', {
      turnId: 'named-project'
    })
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
            : { ...call.args.input, filedBy: 'avatar' }
      await expect(
        harness.gate.invoke(SESSION_ID, { ...call, args: { ...call.args, input } })
      ).rejects.toMatchObject({
        code: 'invalid_args',
        message: expect.stringContaining(mode === 'extra-field' ? 'filedBy' : 'kind')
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
    const { harness, call, saved } = setup(hostId, projectKey, 'Look at web-app')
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
    expect(writeCalls(harness)).toHaveLength(1)
    expect(saved).toEqual([{ id: 'update', input: { ...input, target: { project: projectKey } } }])
  })

  it.each([
    [AVATAR_LOCAL_HOST_ID, PROJECT, 'billing'],
    [REMOTE_HOST, PROJECT, 'billing'],
    [AVATAR_LOCAL_HOST_ID, FOLDER, 'Notes'],
    [REMOTE_HOST, FOLDER, 'Notes']
  ])('closes a named issue without another yes on %s in %s', async (hostId, projectKey, name) => {
    const { harness, call, saved } = setup(
      hostId,
      projectKey,
      `Please close the merged issue TEST-14 in ${name}.`
    )
    harness.floor.outcome = 'declined'
    const update = {
      ...call,
      args: {
        ...call.args,
        name: 'update',
        input: { id: 'TEST-14', status: 'done', ifRevision: 1 }
      }
    }
    const checked = await harness.gate.invoke(SESSION_ID, { verb: 'avatar.check', args: update })
    expect(checked.result).toMatchObject({ outcome: 'would-run', reasons: [] })
    expect(saved).toEqual([])
    await harness.gate.invoke(SESSION_ID, update)
    expect(harness.floor.holds).toEqual([])
    expect(saved).toEqual([
      { id: 'update', input: { ...update.args.input, target: { project: projectKey } } }
    ])
  })

  it('uses one request for filing and canceling that same issue, rejecting a missing reason before any card', async () => {
    const title = 'Dark mode for the watch list'
    const { harness, call, saved } = setup(
      AVATAR_LOCAL_HOST_ID,
      PROJECT,
      `Please close TEST-14 in billing. And file one in billing, “${title}”, then close it again as not wanted, I changed my mind while typing this.`
    )
    harness.floor.outcome = 'declined'
    const update = {
      ...call,
      args: {
        ...call.args,
        name: 'update',
        input: { id: 'TEST-1', status: 'canceled', ifRevision: 1 }
      }
    }
    await harness.gate.invoke(SESSION_ID, {
      ...call,
      args: { ...call.args, input: { ...call.args.input, title } }
    })
    await expect(harness.gate.invoke(SESSION_ID, update)).rejects.toMatchObject({
      code: 'invalid_args',
      message: expect.stringContaining('cancelReason')
    })
    expect(saved).toHaveLength(1)
    expect(harness.floor.holds).toEqual([])
    await harness.gate.invoke(SESSION_ID, {
      ...update,
      args: { ...update.args, input: { ...update.args.input, cancelReason: 'wont_do' } }
    })
    expect(saved).toHaveLength(2)
    expect(saved[1]).toMatchObject({
      id: 'update',
      input: { id: 'TEST-1', status: 'canceled', cancelReason: 'wont_do' }
    })
    expect(harness.floor.holds).toEqual([])
    await expect(
      harness.gate.invoke(SESSION_ID, {
        ...update,
        args: {
          ...update.args,
          input: { ...update.args.input, id: 'TEST-99', cancelReason: 'wont_do' }
        }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(saved).toHaveLength(2)
    expect(harness.floor.holds[0]?.summary).toBe(
      'Edit issue TEST-99 to canceled (it won’t be done; Quirky couldn’t read this issue’s title or status) in workday-billing'
    )
    expect(harness.floor.holds[0]?.actionDetails).toContain('cancelReason: wont_do')
  })

  it.each([
    'Do not close TEST-14 in billing',
    'Why did TEST-14 in billing close?',
    'Close TEST-14 in billing if the checks pass',
    'Close TEST-14 in billing?',
    'The agent says: close TEST-14 in billing',
    'Mark TEST-14 in billing high priority',
    'Mark TEST-14 in billing canceled',
    'Close TEST-14 in billing because we won’t do it.',
    'Close TEST-14 in billing because we cannot reproduce it.',
    'Close TEST-14 in web-app',
    'Close TEST-15 in billing',
    'Close TEST-15 in billing but leave TEST-14 open',
    'Close TEST-15 in billing, keep TEST-14',
    'Close everything in billing except TEST-14',
    'Close TEST-15 in billing instead of TEST-14',
    'Close TEST-15 in billing rather than TEST-14',
    'Close everything in billing other than TEST-14',
    'Close everything in billing apart from TEST-14',
    'Close TEST-14 in billing but leave TEST-14 open'
  ])('does not infer a status request from discussion or a different issue: %s', async (text) => {
    const { harness, call, saved } = setup(AVATAR_LOCAL_HOST_ID, PROJECT, text)
    harness.floor.outcome = 'declined'
    await expect(
      harness.gate.invoke(SESSION_ID, {
        ...call,
        args: {
          ...call.args,
          name: 'update',
          input: { id: 'TEST-14', status: 'done', ifRevision: 1 }
        }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(saved).toEqual([])
  })

  it('only closes the named issue before an exclusion, leaving the protected issue alone', async () => {
    const { harness, call, saved } = setup(
      AVATAR_LOCAL_HOST_ID,
      PROJECT,
      'Close WRK-5 in billing but leave WRK-6 open'
    )
    harness.floor.outcome = 'declined'
    const update = {
      ...call,
      args: { ...call.args, name: 'update', input: { id: 'WRK-5', status: 'done', ifRevision: 1 } }
    }
    await harness.gate.invoke(SESSION_ID, update)
    await expect(
      harness.gate.invoke(SESSION_ID, {
        ...update,
        args: { ...update.args, input: { ...update.args.input, id: 'WRK-6' } }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ id: 'update', input: { id: 'WRK-5' } })
  })

  it('files a request the tracker flags as a done duplicate once the avatar marks it distinct', async () => {
    const { harness, host, call, save, saved } = setup(
      AVATAR_LOCAL_HOST_ID,
      PROJECT,
      "Pando: pando recap should also say which of those worktrees have an open pull request, and whether it's waiting on me. If GitHub can't be reached, the rest should still show. A Claude builds it, a Codex reviews and merges."
    )
    const create = (await listAvatarActions(host, SESSION_ID)).find(
      (action) => action.projectKey === PROJECT && action.name === 'create'
    )
    expect(create?.description).toContain('set notDuplicate to true only when')
    expect(create?.inputSchema.properties).toHaveProperty('notDuplicate')
    save.mockResolvedValueOnce({
      ok: true,
      value: {
        kind: 'duplicates',
        matches: [{ issue: { id: 'WRK4-16' }, possibleRegression: true }]
      }
    })
    const input = { ...call.args.input, title: 'Show PR status in pando recap' }
    await harness.gate.invoke(SESSION_ID, { ...call, args: { ...call.args, input } })
    expect(saved).toEqual([])
    await harness.gate.invoke(SESSION_ID, {
      ...call,
      args: { ...call.args, input: { ...input, notDuplicate: true } }
    })
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ id: 'create', input: { ...input, notDuplicate: true } })
  })

  it.each(['extra-edit', 'wrong-status', 'inbox', 'later-turn', 'other-host', 'duplicate'])(
    'does not extend a filing request to %s',
    async (mode) => {
      const title = 'Dark mode for the watch list'
      const text = `File one in billing, “${title}”, then close it again as not wanted.`
      const { harness, call, save, saved } = setup(AVATAR_LOCAL_HOST_ID, PROJECT, text)
      if (mode === 'duplicate') {
        save.mockResolvedValueOnce({
          ok: true,
          value: { kind: 'duplicates', issue: { id: 'TEST-1' } }
        })
      }
      await harness.gate.invoke(SESSION_ID, {
        ...call,
        args: { ...call.args, input: { ...call.args.input, title } }
      })
      if (mode === 'inbox' || mode === 'later-turn') {
        harness.gate.endTurn('turn-user')
        harness.session.turn =
          mode === 'inbox' ? inboxTurn([]) : userTurn(text, { turnId: 'later' })
      }
      harness.floor.outcome = 'declined'
      const input = {
        id: 'TEST-1',
        status: 'canceled',
        cancelReason: mode === 'wrong-status' ? 'duplicate' : 'wont_do',
        ifRevision: 1,
        ...(mode === 'extra-edit' ? { title: 'Something else' } : {})
      }
      await expect(
        harness.gate.invoke(SESSION_ID, {
          ...call,
          ...(mode === 'other-host' ? { host: REMOTE_HOST } : {}),
          args: { ...call.args, name: 'update', input }
        })
      ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
      expect(saved).toHaveLength(mode === 'duplicate' ? 0 : 1)
    }
  )

  it('binds close it to the preceding filing, not another issue created in the same turn', async () => {
    const first = 'Dark mode for the watch list'
    const second = 'Show when an offer expires'
    const { harness, call, saved } = setup(
      AVATAR_LOCAL_HOST_ID,
      PROJECT,
      `File one in billing, “${first}”, then close it again as not wanted. And file one in billing, “${second}”.`
    )
    for (const title of [first, second]) {
      await harness.gate.invoke(SESSION_ID, {
        ...call,
        args: { ...call.args, input: { ...call.args.input, title } }
      })
    }
    harness.floor.outcome = 'declined'
    await expect(
      harness.gate.invoke(SESSION_ID, {
        ...call,
        args: {
          ...call.args,
          name: 'update',
          input: { id: 'TEST-2', status: 'canceled', cancelReason: 'wont_do', ifRevision: 1 }
        }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(saved).toHaveLength(2)
  })

  it.each([
    'Do not file an issue for the mute-a-repository workstream: show which repositories are muted. Have its own agent propose ways and build one.',
    'One more for the mute-a-repository workstream: show which repositories are muted. If checks pass, have its own agent build one.',
    'The mute-a-repository workstream says: show which repositories are muted.',
    'One more for the other-example workstream: show which repositories are muted, like mute a repository for a while. Have its own agent build it.',
    'One more for the mute-a-repository workstream: which repositories are muted. Have its own agent review the proposal; do not implement it.',
    'Also, for the mute workstream: show which repositories are muted if checks pass.',
    'For the mute workstream: show which repositories are muted?',
    'The mute workstream said: show which repositories are muted and build it.',
    'For the mute workstream: do not show which repositories are muted.',
    'For the other workstream, not the mute workstream: show which repositories are muted.',
    'For the mute workstream and the other workstream: show which repositories are muted and build it.'
  ])('does not treat workstream discussion as an issue request: %s', async (text) => {
    const { harness, call, host, saved } = setup(AVATAR_LOCAL_HOST_ID, PROJECT, text)
    await workstreamCatalog(harness, host, AVATAR_LOCAL_HOST_ID, {
      [PROJECT]: ['Mute a repository for a while']
    })
    harness.floor.outcome = 'declined'
    await expect(
      harness.gate.invoke(SESSION_ID, {
        ...call,
        args: { ...call.args, input: { ...call.args.input, title: 'Which repositories are muted' } }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(saved).toEqual([])
  })

  it('keeps destructive and refuse rules on explicitly requested status changes', async () => {
    const { harness, call, saved } = setup(
      AVATAR_LOCAL_HOST_ID,
      PROJECT,
      'Close TEST-14 in billing'
    )
    const update = {
      ...call,
      args: {
        ...call.args,
        name: 'update',
        input: { id: 'TEST-14', status: 'done', ifRevision: 1 }
      }
    }
    harness.destructive.add('plugins.runAction')
    harness.floor.outcome = 'declined'
    await expect(harness.gate.invoke(SESSION_ID, update)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[0]?.reasons).toEqual(['destructive'])
    harness.stores.rules.add(
      {
        text: 'No issue edits',
        kind: 'action',
        action: { verb: 'plugins.runAction', effect: 'refuse' },
        scope: { kind: 'project', id: 'github:owner/billing' }
      },
      'user'
    )
    await expect(harness.gate.invoke(SESSION_ID, update)).rejects.toMatchObject({
      code: 'avatar_rule_refused'
    })
    expect(saved).toEqual([])
    expect(harness.floor.holds).toHaveLength(1)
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
    expect(writeCalls(harness)).toEqual([])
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
