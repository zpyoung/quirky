import { describe, expect, it } from 'vitest'
import {
  AVATAR_DIGEST_PROJECTS,
  AVATAR_DIGEST_REQUEST
} from '../../../tests/fixtures/avatar-digest-request'
import { SESSION_ID, REMOTE_HOST, inboxTurn, userTurn } from './avatar-gate.test-fixture'
import { setupIssueAction } from './avatar-issue-create.test.fixture'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { buildTurnScope } from './avatar-turn-scope'

const SERVICE = 'workday-digest-service'
const WEB = 'workday-digest-web'
const SCREEN = 'workday-pando::/work/disk-space-check'
const ROUND_16_REQUEST =
  'The digest summary comes out long on a busy week and I asked for a short one. When a repository has more than five merges, give the count and the three that matter most, and keep the whole thing under about 15 lines. File it, have one agent do it, another check it, merge when the mac checks are green and restart my digest.'

function familyWorld(
  hostId: string,
  text = AVATAR_DIGEST_REQUEST,
  folderScreen = false,
  names: readonly string[] = AVATAR_DIGEST_PROJECTS
) {
  const world = setupIssueAction(hostId, `project:${SERVICE}`, text, [hostId])
  const { harness, plugin } = world
  const projects = names.map((name) => ({
    id: name,
    displayName: name,
    sourceRepoIds: [name]
  }))
  const worktrees = projects.map((project) => ({
    id: project.id === 'workday-pando' ? SCREEN : `${project.id}::/work/main`,
    repoId: project.id,
    projectId: project.id,
    displayName: project.id === 'workday-pando' ? 'disk-space-check' : 'main'
  }))
  plugin.projectScopes.push(...projects.map((project) => `project:${project.id}`))
  harness.rpc.on(hostId, 'project.list', () => ({ projects }))
  harness.rpc.on(hostId, 'repo.list', () => ({
    repos: projects.map(({ id, displayName }) => ({ id, displayName }))
  }))
  harness.rpc.on(hostId, 'worktree.list', () => ({ worktrees }))
  harness.rpc.on(hostId, 'worktree.show', (params) => {
    const id =
      typeof params === 'object' && params !== null && 'worktree' in params
        ? String(params.worktree)
        : ''
    return { worktree: worktrees.find((worktree) => worktree.id === id) }
  })
  const screen = userTurn(text, { screenWorktreeId: folderScreen ? 'folder:notes' : SCREEN })
  harness.session.turn = {
    ...screen,
    screenContext: screen.screenContext && { ...screen.screenContext, hostId }
  }
  harness.floor.outcome = 'declined'
  return { ...world, worktrees }
}

const HOSTS = [AVATAR_LOCAL_HOST_ID, REMOTE_HOST]

describe('a typed project family is not an unresolved single project', () => {
  it.each(
    HOSTS.flatMap((hostId) => [false, true].map((folderScreen) => ({ hostId, folderScreen })))
  )(
    'files the round-25 job in either digest project on $hostId, folder screen $folderScreen',
    async ({ hostId, folderScreen }) => {
      const { harness, call, saved } = familyWorld(hostId, AVATAR_DIGEST_REQUEST, folderScreen)
      for (const project of [SERVICE, WEB]) {
        const issue = {
          ...call,
          args: {
            ...call.args,
            projectKey: `project:${project}`,
            input: {
              kind: 'task',
              title: 'Digest "Still on this Mac" section, one line per project',
              description: AVATAR_DIGEST_REQUEST
            }
          }
        }
        const checked = await harness.gate.invoke(SESSION_ID, { verb: 'avatar.check', args: issue })
        expect(checked.result).toMatchObject({ outcome: 'would-run', reasons: [] })
        expect(saved).toEqual(project === SERVICE ? [] : [expect.anything()])
        await harness.gate.invoke(SESSION_ID, issue)
      }
      expect(saved).toHaveLength(2)
      expect(harness.floor.holds).toEqual([])
    }
  )

  it.each([
    'Digest: build the week page, but leave ShopScout alone.',
    AVATAR_DIGEST_REQUEST,
    'Digest: build the week page. Don’t file anything.',
    'Digest: what is already on the week page?',
    'workday: build the week page.',
    'digest-web: build the week page.',
    'workday-digest-web: build the week page.'
  ])('does not give the avatar every project: %s', async (text) => {
    const { harness, call, saved } = familyWorld(AVATAR_LOCAL_HOST_ID, text, false, [
      ...AVATAR_DIGEST_PROJECTS,
      'outside-project'
    ])
    const project =
      text === AVATAR_DIGEST_REQUEST || text.includes('ShopScout') ? 'workday-shopscout' : SERVICE
    const issue = { ...call, args: { ...call.args, projectKey: `project:${project}` } }
    const checked = await harness.gate.invoke(SESSION_ID, { verb: 'avatar.check', args: issue })
    expect(checked.result).toMatchObject({ outcome: 'would-hold', reasons: ['out-of-scope'] })
    await expect(harness.gate.invoke(SESSION_ID, issue)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
  })

  it.each(HOSTS)(
    'keeps families opt-in and never grants typed consent to report turns on %s',
    async (hostId) => {
      const { harness, call, saved } = familyWorld(hostId)
      const turn = harness.session.turn
      if (turn === null) {
        throw new Error('a typed turn is required')
      }
      const scope = await buildTurnScope(turn, { rpc: harness.rpc, hostIds: () => [hostId] })
      expect(scope.repoIds).not.toContain(SERVICE)
      expect(scope.projectIds).not.toContain(SERVICE)
      harness.session.turn = {
        ...inboxTurn([`repo:${hostId}:${SERVICE}`]),
        userText: AVATAR_DIGEST_REQUEST
      }
      await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
        code: 'avatar_floor_declined'
      })
      expect(saved).toEqual([])
    }
  )

  it('resolves Digest even when these are the only projects on the host', async () => {
    const { harness, call, saved } = familyWorld(AVATAR_LOCAL_HOST_ID)
    const names = [SERVICE, WEB]
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'project.list', () => ({
      projects: names.map((name) => ({ id: name, displayName: name, sourceRepoIds: [name] }))
    }))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'repo.list', () => ({
      repos: names.map((name) => ({ id: name, displayName: name }))
    }))
    await harness.gate.invoke(SESSION_ID, call)
    expect(saved).toHaveLength(1)
    expect(harness.floor.holds).toEqual([])
  })

  it('does not collapse different spellings into authority for another project', async () => {
    const { harness } = familyWorld(AVATAR_LOCAL_HOST_ID, 'foo-bar: build the week page.')
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'project.list', () => ({
      projects: [
        { id: 'one', displayName: 'foo-bar', sourceRepoIds: ['one'] },
        { id: 'two', displayName: 'foo_bar', sourceRepoIds: ['two'] }
      ]
    }))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'repo.list', () => ({ repos: [] }))
    const turn = harness.session.turn
    if (turn === null) {
      throw new Error('a typed turn is required')
    }
    for (const allowProjectFamilies of [false, true]) {
      const scope = await buildTurnScope(
        { ...turn, screenContext: null },
        {
          rpc: harness.rpc,
          hostIds: () => [AVATAR_LOCAL_HOST_ID],
          allowProjectFamilies
        }
      )
      expect(scope.projectIds).toEqual(['one'])
    }
  })

  it('does not infer a top-level namespace family when another project is registered', async () => {
    const { harness, call, saved } = familyWorld(
      AVATAR_LOCAL_HOST_ID,
      'workday: build the week page.',
      false,
      ['workday-api', 'workday-web', 'outside-project']
    )
    await expect(
      harness.gate.invoke(SESSION_ID, {
        ...call,
        args: { ...call.args, projectKey: 'project:workday-api' }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(saved).toEqual([])
  })

  it('does not grant File it consent to an excluded family member', async () => {
    const { harness, call, saved } = familyWorld(
      AVATAR_LOCAL_HOST_ID,
      `${ROUND_16_REQUEST} Don’t touch digest-web.`
    )
    await expect(
      harness.gate.invoke(SESSION_ID, {
        ...call,
        args: {
          ...call.args,
          projectKey: `project:${WEB}`,
          input: { ...call.args.input, title: 'The digest summary comes out long on a busy week' }
        }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(saved).toEqual([])
  })

  it.each(HOSTS)('fails closed when the project catalog is unavailable on %s', async (hostId) => {
    const { harness, call, saved } = familyWorld(hostId)
    harness.rpc.on(hostId, 'project.list', () => {
      throw new Error('offline')
    })
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(saved).toEqual([])
  })

  it.each(HOSTS)('starts the round-25 digest work but not ShopScout on %s', async (hostId) => {
    const { harness, worktrees } = familyWorld(hostId)
    harness.rpc.on(hostId, 'status.get', () => ({ capabilities: ['avatar-agent.v1'] }))
    for (const project of [SERVICE, WEB, 'workday-shopscout']) {
      const worktree = worktrees.find((candidate) => candidate.repoId === project)
      if (worktree === undefined) {
        throw new Error('the destination must exist')
      }
      for (const action of [
        {
          verb: 'worktree.create',
          host: hostId,
          args: { repo: project, agent: 'claude', prompt: AVATAR_DIGEST_REQUEST }
        },
        {
          verb: 'agent.launch',
          host: hostId,
          args: { worktree: worktree.id, agent: 'claude', prompt: AVATAR_DIGEST_REQUEST }
        }
      ]) {
        const checked = await harness.gate.invoke(SESSION_ID, {
          verb: 'avatar.check',
          args: action
        })
        if (project === 'workday-shopscout') {
          expect(checked.result).toMatchObject({ outcome: 'would-hold', reasons: ['out-of-scope'] })
          await expect(harness.gate.invoke(SESSION_ID, action)).rejects.toMatchObject({
            code: 'avatar_floor_declined'
          })
        } else {
          expect(checked.result).toMatchObject({ outcome: 'would-run', reasons: [] })
          await harness.gate.invoke(SESSION_ID, action)
        }
      }
    }
    expect(harness.floor.holds).toHaveLength(2)
    const started = harness.rpc.calls.filter(({ method }) =>
      ['worktree.create', 'agent.launch'].includes(method)
    )
    expect(started).toHaveLength(4)
    expect(started.every((call) => call.hostId === hostId)).toBe(true)
  })

  it.each([SERVICE, 'workday-shopscout'])(
    'keeps the round-16 File it instruction scoped to the named family, destination %s',
    async (project) => {
      const { harness, call, saved } = familyWorld(AVATAR_LOCAL_HOST_ID, ROUND_16_REQUEST)
      const issue = {
        ...call,
        args: {
          ...call.args,
          projectKey: `project:${project}`,
          input: { ...call.args.input, title: 'The digest summary comes out long on a busy week' }
        }
      }
      if (project === SERVICE) {
        await harness.gate.invoke(SESSION_ID, issue)
        expect(saved).toHaveLength(1)
        expect(harness.floor.holds).toEqual([])
      } else {
        await expect(harness.gate.invoke(SESSION_ID, issue)).rejects.toMatchObject({
          code: 'avatar_floor_declined'
        })
        expect(saved).toEqual([])
      }
    }
  )

  it.each([false, true])(
    'does not change unique-ID closing when digest is mentioned, duplicate %s',
    async (duplicate) => {
      const { harness, call, issues, saved } = familyWorld(
        AVATAR_LOCAL_HOST_ID,
        'The digest is live. Close WRK2-9.'
      )
      issues.set(`project:${SERVICE}`, new Set(['WRK2-9']))
      if (duplicate) {
        issues.set(`project:${WEB}`, new Set(['WRK2-9']))
      }
      const update = {
        ...call,
        args: {
          ...call.args,
          name: 'update',
          input: { id: 'WRK2-9', status: 'done', ifRevision: 1 }
        }
      }
      if (duplicate) {
        await expect(harness.gate.invoke(SESSION_ID, update)).rejects.toMatchObject({
          code: 'avatar_floor_declined'
        })
        expect(saved).toEqual([])
      } else {
        await harness.gate.invoke(SESSION_ID, update)
        expect(saved).toHaveLength(1)
        expect(harness.floor.holds).toEqual([])
      }
    }
  )
})
