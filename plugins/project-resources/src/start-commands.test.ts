import type { FileReference } from '@quirky/plugin-sdk'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENTS,
  APP,
  DESKTOP,
  NOTES,
  PAIRED,
  prepareResourceCommands,
  TWIN
} from './fixtures/command-caller'
import { prepareStarts, startOf, WORKTREE } from './fixtures/planned-start'
import { verifyLoopDraft } from './loop-draft-check'

const mac = prepareResourceCommands()
const { host, call, save } = mac
const { shared, sharedTarget, plan, confirm, check, cancel, backlinks, sends, inStore } =
  prepareStarts(mac)

const START = new Date('2026-12-01T09:00:00Z')
const MINUTE_MS = 60_000
const later = (minutes: number) => vi.setSystemTime(START.getTime() + minutes * MINUTE_MS)
const LAUNCHED = {
  status: 'started',
  sessionId: 'session-1',
  surface: 'chat',
  agent: 'claude',
  model: null,
  startedAt: START.toISOString()
} as const
const RECEIPT = {
  state: 'started',
  sessionId: 'session-1',
  surface: 'chat',
  agent: 'claude',
  startedAt: START.toISOString(),
  prompt: 'sent'
} as const
const CHANGED = { ok: false, code: 'start_changed' }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: START })
})

describe('a task', () => {
  it.each([
    [APP, WORKTREE, 'app'],
    [NOTES, NOTES, 'Notes']
  ])(
    'in %s starts one agent, however often the button is pressed',
    async (projectKey, workspaceId, place) => {
      const guide = await shared(projectKey)
      const draft = startOf(await plan([guide], { projectKey, workspaceId }))
      expect(draft).toMatchObject({ state: 'draft', canSend: true, placeName: place })
      expect(sends()).toBe(0)
      expect(await backlinks(guide, projectKey)).toEqual([])

      const { promise, resolve } = Promise.withResolvers<typeof LAUNCHED>()
      host.sessions.launch.mockReturnValue(promise)
      const first = confirm(draft, projectKey)
      expect(startOf(await confirm(draft, projectKey))).toMatchObject({
        state: 'sending',
        canSend: false
      })
      host.sessions.receipt.mockResolvedValue(RECEIPT)
      resolve(LAUNCHED)
      expect(startOf(await first)).toMatchObject({
        state: 'applied',
        worker: 'started',
        instructions: 'sent',
        reference: 'session-1'
      })
      await check(draft, projectKey)
      expect(startOf(await confirm(draft, projectKey))).toMatchObject({ state: 'applied' })

      expect(host.sessions.launch.mock.calls).toEqual([
        [
          {
            operationId: `start:${draft.digest}`,
            projectKey,
            workspaceId,
            agent: 'claude',
            title: 'Fix the login page',
            prompt: draft.preview?.prompt,
            reviewed: { surface: 'chat', permissionMode: 'ask' }
          }
        ]
      ])
      const use = {
        route: `quirky://resources/${guide.id}`,
        kind: 'session',
        id: 'session-1',
        name: place,
        basis: 'curated'
      }
      expect(await backlinks(guide, projectKey)).toEqual([use])
      // The host refuses a whole search answer when one use has no route.
      expect(await call('resources.search', { query: use.route })).toMatchObject({
        value: { items: [{ uses: [use], useCount: 1 }] }
      })
      expect(await call('resources.list', { projectKey })).toMatchObject({
        value: { starts: [{ resourceId: guide.id, kind: 'session', id: 'session-1', name: place }] }
      })
    }
  )

  it('is only looked up after its answer was lost', async () => {
    const guide = await shared()
    const draft = startOf(await plan([guide]))
    host.sessions.launch.mockRejectedValue(new Error('timed out'))
    expect(startOf(await confirm(draft))).toMatchObject({ state: 'unknown', canSend: false })

    host.sessions.receipt.mockResolvedValue({ state: 'pending' })
    expect(startOf(await check(draft))).toMatchObject({ state: 'sending' })
    host.sessions.receipt.mockRejectedValue(new Error('offline'))
    expect(startOf(await check(draft))).toMatchObject({ state: 'unknown' })
    expect(await cancel(draft)).toMatchObject({ code: 'start_unresolved' })
    expect(await backlinks(guide)).toEqual([])

    host.sessions.receipt.mockResolvedValue({ ...RECEIPT, prompt: 'missed' })
    for (let press = 0; press < 2; press += 1) {
      expect(startOf(await check(draft))).toMatchObject({
        state: 'applied',
        instructions: 'missed'
      })
    }
    expect(sends()).toBe(1)
    expect(await backlinks(guide)).toHaveLength(1)
  })

  it('can be sent again only once its owner can tell that it never arrived', async () => {
    const draft = startOf(await plan([await shared()]))
    host.sessions.launch.mockRejectedValueOnce(new Error('timed out'))
    await confirm(draft)
    // The request may still be on its way.
    expect(startOf(await confirm(draft))).toMatchObject({ state: 'unknown', canSend: false })
    expect(sends()).toBe(1)

    later(2)
    expect(startOf(await check(draft))).toMatchObject({
      state: 'not_found',
      canSend: true,
      preview: draft.preview
    })
    host.sessions.launch.mockResolvedValue(LAUNCHED)
    expect(startOf(await confirm(draft))).toMatchObject({
      state: 'applied',
      instructions: 'unconfirmed'
    })
    expect(sends()).toBe(2)
    const operations = host.sessions.launch.mock.calls.map(([{ operationId }]) => operationId)
    expect(new Set(operations).size).toBe(1)
  })

  it('proves nothing by what its owner may have forgotten, or once the preview is old', async () => {
    const draft = startOf(await plan([await shared()]))
    host.sessions.launch.mockRejectedValue(new Error('timed out'))
    await confirm(draft)
    later(11)
    expect(startOf(await check(draft))).toMatchObject({ state: 'not_found', canSend: false })
    expect(startOf(await confirm(draft))).toMatchObject({ state: 'not_found' })
    later(25 * 60)
    expect(startOf(await check(draft))).toMatchObject({ state: 'unknown', canSend: false })
    expect(sends()).toBe(1)
  })

  it('names no work that the host stopped', async () => {
    const guide = await shared()
    const draft = startOf(await plan([guide]))
    host.sessions.launch.mockResolvedValue(LAUNCHED)
    host.sessions.receipt.mockResolvedValue({ state: 'stopped' })
    expect(startOf(await confirm(draft))).toMatchObject({
      state: 'applied',
      worker: 'stopped',
      canSend: false
    })
    expect(await backlinks(guide)).toEqual([])
  })

  it('that was refused, canceled or left too long was never started', async () => {
    const guide = await shared()
    const refused = startOf(await plan([guide]))
    const reason = 'This agent now opens with other permissions than /Users/sam approved.'
    host.sessions.launch.mockResolvedValue({ status: 'refused', code: 'agent_unavailable', reason })
    expect(startOf(await confirm(refused))).toMatchObject({
      state: 'refused',
      reason: 'agent_unavailable'
    })
    expect(startOf(await confirm(refused))).toMatchObject({ state: 'refused' })
    expect(sends()).toBe(1)

    const canceled = startOf(await plan([guide]))
    expect(startOf(await cancel(canceled))).toMatchObject({ state: 'canceled' })
    expect(startOf(await confirm(canceled))).toMatchObject({ state: 'canceled' })

    const old = startOf(await plan([guide]))
    later(10)
    expect(startOf(await check(old))).toMatchObject({ state: 'canceled', reason: 'expired' })
    expect(await confirm(old)).toMatchObject({ ok: false, code: 'start_expired' })
    expect(startOf(await confirm(old))).toMatchObject({ state: 'canceled' })

    expect(sends()).toBe(1)
    expect(await backlinks(guide)).toEqual([])
    const listed = JSON.stringify(await call('starts.list', { projectKey: APP }))
    expect(listed).not.toMatch(/applied|running|Users/)
  })
})

it('investigates with Claude in Plan mode only', async () => {
  const input = { target: 'investigation', agent: undefined }
  const guide = await shared()
  const draft = startOf(await plan([guide], input))
  host.sessions.launch.mockResolvedValue({ ...LAUNCHED, surface: 'terminal' })
  await confirm(draft)
  expect(host.sessions.launch).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      agent: 'claude',
      reviewed: { surface: 'terminal', permissionMode: 'plan' }
    })
  )

  host.sessions.agents.mockResolvedValue({ agents: AGENTS.filter(({ id }) => id !== 'claude') })
  expect(await plan([guide], input)).toMatchObject({ code: 'start_unavailable' })
  expect(await call('starts.options', { projectKey: APP })).toMatchObject({
    value: { targets: { task: null, investigation: 'no_claude' } }
  })
})

describe('what was reviewed', () => {
  const sql = (statement: string) => () => inStore((db: DatabaseSync) => db.exec(statement))
  const agentsAre = (agents: typeof AGENTS) => () => {
    host.sessions.agents.mockResolvedValue({ agents })
  }
  const worktrees = [{ id: 'repo-app::/work/app', repoId: 'repo-app', projectId: 'app' }]

  it.each<[string, () => unknown, () => unknown]>([
    [
      'text',
      sql('UPDATE resources SET revision = revision + 1'),
      sql('UPDATE resources SET revision = revision - 1')
    ],
    [
      'source',
      sql('UPDATE resources SET binding_revision = binding_revision + 1'),
      sql('UPDATE resources SET binding_revision = binding_revision - 1')
    ],
    [
      'visibility',
      sql("UPDATE resources SET visibility = 'people'"),
      sql("UPDATE resources SET visibility = 'agents'")
    ],
    [
      'health',
      sql(
        `INSERT INTO resource_health
         SELECT host_id, project_key, id, 'missing', NULL, 'none', NULL, NULL, 1 FROM resources`
      ),
      sql('DELETE FROM resource_health')
    ],
    [
      'workspace',
      () => {
        host.worktrees = []
      },
      () => {
        host.worktrees = worktrees
      }
    ],
    ['agent', agentsAre([]), agentsAre(AGENTS)],
    [
      'permission',
      agentsAre([{ ...AGENTS[0]!, starts: [{ surface: 'chat', permissionMode: 'full-access' }] }]),
      agentsAre(AGENTS)
    ]
  ])('ends with a change of its %s, even when that is undone', async (_what, change, undo) => {
    const draft = startOf(await plan([await shared()]))
    change()
    expect(await confirm(draft)).toMatchObject(CHANGED)
    undo()
    expect(startOf(await confirm(draft))).toMatchObject({ state: 'canceled', canSend: false })
    expect(sends()).toBe(0)
  })

  it('ends once access was taken back, even when nobody pressed anything meanwhile', async () => {
    const guide = await shared()
    const draft = startOf(await plan([guide]))
    host.withdrawals = { [TWIN]: 1, [APP]: 1 }
    expect(await confirm(draft)).toMatchObject(CHANGED)
    expect(sends()).toBe(0)

    const again = startOf(await plan([guide]))
    host.withdrawals = { [TWIN]: 2, [APP]: 1 }
    host.sessions.launch.mockResolvedValue(LAUNCHED)
    expect(startOf(await confirm(again))).toMatchObject({ state: 'applied' })
  })

  it('stays when nobody could tell whether it changed', async () => {
    const draft = startOf(await plan([await shared()]))
    host.files.inspect.mockResolvedValueOnce({ results: [{ state: 'offline' }] })
    expect(await confirm(draft)).toMatchObject({ code: 'start_unavailable' })
    host.sessions.agents.mockRejectedValueOnce(new Error('The host is busy'))
    expect(await confirm(draft)).toMatchObject({ code: 'start_unavailable' })
    expect(sends()).toBe(0)
    host.sessions.launch.mockResolvedValue(LAUNCHED)
    expect(startOf(await confirm(draft))).toMatchObject({ state: 'applied' })
  })

  it('is the file as the chosen workspace has it, and not as another one does', async () => {
    const other = 'worktree:repo-app::/work/app-review'
    host.worktrees = [
      ...worktrees,
      { id: 'repo-app::/work/app-review', repoId: 'repo-app', projectId: 'app' }
    ]
    const contents = new Map([
      [WORKTREE, 'a'],
      [other, 'b'],
      [NOTES, 'c']
    ])
    const seenIn = ({ place }: FileReference) => {
      const text = place.kind === 'workspace' ? contents.get(place.workspaceId) : 'a'
      const isFile = place.kind !== 'external' && place.path !== '.'
      return text
        ? { state: 'available' as const, ...(isFile ? { revision: text.repeat(64) } : {}) }
        : { state: 'missing' as const }
    }
    host.files.inspect.mockImplementation(async ({ references }) => ({
      results: references.map(seenIn)
    }))
    host.sessions.launch.mockResolvedValue(LAUNCHED)
    const target = { kind: 'project-path', path: 'docs/plan.md', item: 'file' }
    const file = await sharedTarget(target)
    const note = await sharedTarget(target, NOTES)

    const kept = startOf(await plan([file]))
    contents.set(other, 'd')
    contents.set(NOTES, 'e')
    expect(startOf(await confirm(kept))).toMatchObject({ state: 'applied' })
    const edited = startOf(await plan([file]))
    contents.set(WORKTREE, 'f')
    expect(await confirm(edited)).toMatchObject(CHANGED)

    const inFolder = { projectKey: NOTES, workspaceId: NOTES }
    const editedNote = startOf(await plan([note], inFolder))
    contents.set(NOTES, 'a')
    expect(await confirm(editedNote, NOTES)).toMatchObject(CHANGED)
    contents.delete(NOTES)
    expect(await plan([note], inFolder)).toMatchObject({ code: 'start_unavailable' })
    expect(sends()).toBe(1)
  })
})

it('gives an agent nothing that is for people or in another place', async () => {
  const { entry: salaries } = await save(APP, 'https://example.com/salaries', 'Salaries 2026')
  const refused = await plan([await shared(), salaries])
  expect(refused).toMatchObject({ ok: false, code: 'people_only' })
  expect(JSON.stringify(refused)).not.toContain('Salaries')

  const outside = await sharedTarget({
    kind: 'external-item',
    handle: 'handle-1',
    name: 'Budget.numbers',
    item: 'file'
  })
  expect(await plan([outside])).toMatchObject({ code: 'start_unavailable' })

  host.worktrees.push({ id: 'repo-app::/work/review', repoId: 'repo-app', projectId: 'app' })
  const inReview = await sharedTarget({
    kind: 'workspace-path',
    workspaceKey: 'worktree:repo-app::/work/review',
    path: 'src'
  })
  expect(await plan([inReview])).toMatchObject({ code: 'other_workspace' })
  const workstream = { target: 'workstream', workspaceId: undefined }
  expect(await plan([inReview], workstream)).toMatchObject({ code: 'other_workspace' })
})

it('starts nothing on another computer', async () => {
  const guide = await shared()
  const workspaceId = 'runtime:server::/work/app'
  expect(await plan([guide], { workspaceId })).toMatchObject({ code: 'unknown_workspace' })

  host.sessions.agents.mockRejectedValue(new Error('On an SSH host.'))
  expect(await plan([guide])).toMatchObject({ code: 'start_unavailable' })
  host.files.inspect.mockResolvedValue({ results: [{ state: 'unsupported', reason: 'remote' }] })
  expect(await plan([guide])).toMatchObject({ code: 'start_unavailable' })
  expect(await call('starts.options', { projectKey: APP })).toMatchObject({
    value: {
      targets: { task: 'remote', investigation: 'remote', loop: 'remote', workstream: 'remote' },
      workspaces: [{ id: WORKTREE, disabled: 'remote' }]
    }
  })
  expect(sends()).toBe(0)
})

describe('a loop', () => {
  const input = { target: 'loop', agent: undefined }
  const verify = ({ digest }: { digest: string }, caller = {}) =>
    verifyLoopDraft(
      mac.context({ ...DESKTOP, subject: 'loops', projectKeys: [APP], ...caller }),
      { operationId: `start:${digest}` },
      () => {}
    )

  it('is only a draft until its own button was pressed', async () => {
    const guide = await shared()
    const draft = startOf(await plan([guide], input))
    expect(await verify(draft)).toEqual({ ready: false })
    for (let press = 0; press < 2; press += 1) {
      expect(startOf(await confirm(draft))).toMatchObject({ state: 'opened', canSend: true })
    }
    expect(host.sessions.draftLoop.mock.calls[0]).toEqual([
      {
        operationId: `start:${draft.digest}`,
        projectKey: APP,
        workspaceId: WORKTREE,
        name: 'Fix the login page',
        prompt: draft.preview?.prompt
      }
    ])
    expect(host.sessions.draftLoop.mock.calls[1]).toEqual(host.sessions.draftLoop.mock.calls[0])
    expect(await backlinks(guide)).toEqual([])
    expect(await verify(draft)).toEqual({ ready: true })

    host.sessions.loopStart.mockResolvedValue({ state: 'started', loopId: 'loop-1', name: 'Fix' })
    expect(startOf(await check(draft))).toMatchObject({ state: 'applied', reference: 'loop-1' })
    await check(draft)
    expect(await backlinks(guide)).toMatchObject([{ kind: 'loop', id: 'loop-1', name: 'app' }])
    expect(await verify(draft)).toEqual({ ready: false })
  })

  it('cannot start once a resource changed, access was off or its preview is old', async () => {
    const guide = await shared()
    const draft = startOf(await plan([guide], input))
    await confirm(draft)
    inStore((db) => db.exec("UPDATE resources SET visibility = 'people'"))
    expect(await verify(draft)).toEqual({ ready: false })
    inStore((db) => db.exec("UPDATE resources SET visibility = 'agents'"))
    expect(await verify(draft)).toEqual({ ready: true })
    await expect(verify(draft, { kind: 'paired-device' })).rejects.toThrow(/^scope_denied$/)
    host.files.inspect.mockRejectedValueOnce(new Error('busy'))
    await expect(verify(draft)).rejects.toThrow()

    host.approved = [TWIN]
    await expect(verify(draft)).rejects.toThrow(/^scope_denied$/)
    host.approved = [APP]
    host.withdrawals = { [APP]: 1 }
    expect(await verify(draft)).toEqual({ ready: false })

    const old = startOf(await plan([guide], input))
    await confirm(old)
    later(29)
    expect(await verify(old)).toEqual({ ready: true })
    later(30)
    expect(await verify(old)).toEqual({ ready: false })
  })

  it('is withdrawn when it is canceled, unless it is already starting', async () => {
    const draft = startOf(await plan([await shared()], input))
    await confirm(draft)
    host.sessions.loopStart.mockResolvedValue({ state: 'pending' })
    expect(await cancel(draft)).toMatchObject({ code: 'start_unresolved' })
    host.sessions.loopStart.mockResolvedValue({ state: 'missing' })
    expect(startOf(await cancel(draft))).toMatchObject({ state: 'canceled' })
    expect(host.sessions.loopStart).toHaveBeenLastCalledWith({
      operationId: `start:${draft.digest}`,
      projectKey: APP,
      withdraw: true
    })
  })

  it('was not opened when no window could show it', async () => {
    const draft = startOf(await plan([await shared()], input))
    host.sessions.draftLoop.mockResolvedValue({ result: 'unavailable' })
    host.sessions.loopStart.mockResolvedValue({ state: 'missing' })
    expect(startOf(await confirm(draft))).toMatchObject({
      state: 'refused',
      reason: 'window_unavailable'
    })
  })
})

describe('a Workstream', () => {
  const input = { target: 'workstream', workspaceId: undefined, agent: 'codex', workerLimit: 2 }
  const committed = (launch: object) => ({
    available: true as const,
    result: { state: 'committed', workstreamId: 'ws-1', name: 'Fix the login page', launch }
  })

  it('is created once and linked to what it was started from', async () => {
    const guide = await shared()
    const draft = startOf(await plan([guide], input))
    host.requests.send.mockResolvedValue(committed({ state: 'pending' }))
    expect(startOf(await confirm(draft))).toMatchObject({ state: 'applied', worker: 'pending' })
    expect(host.requests.send.mock.calls).toEqual([
      [
        {
          pluginKey: 'quirky.workstreams',
          name: 'work.createFromResources',
          version: 1,
          projectKey: APP,
          input: {
            operationId: `start:${draft.digest}`,
            title: 'Fix the login page',
            prompt: draft.preview?.prompt,
            coordinator: { agent: 'codex', permissionMode: 'own-settings' },
            workerLimit: 2,
            source: {
              namespace: 'quirky.project-resources',
              startId: draft.id,
              digest: draft.digest,
              resources: [guide.id]
            },
            approval: { subject: 'owner', digest: draft.digest, expiresAt: draft.expiresAt }
          }
        }
      ]
    ])

    host.requests.send.mockResolvedValue(
      committed({ state: 'confirmed', sessionId: 'session-1', promptDelivered: false })
    )
    expect(startOf(await check(draft))).toMatchObject({
      state: 'applied',
      worker: 'started',
      instructions: 'missed'
    })
    expect(sends()).toBe(1)
    expect(await backlinks(guide)).toMatchObject([
      { kind: 'workstream', id: 'ws-1', name: 'Fix the login page' }
    ])
    expect(await call('resources.list', { projectKey: APP })).toMatchObject({
      value: { associations: [{ kind: 'workstream' }], starts: [] }
    })
  })

  it('is still named once on a resource that has no room for another link', async () => {
    const guide = await shared()
    const draft = startOf(await plan([guide], input))
    inStore((db) => {
      const link = db.prepare(
        `INSERT INTO associations VALUES ('local', ?, ?, 1, ?, NULL, 'local', 'quirky.workstreams',
           'workstream', ?, 'Earlier', 'Plan', NULL, 1, 1, 1)`
      )
      for (let index = 10; index < 60; index += 1) {
        const id = `lnk_00000000-0000-4000-8000-0000000000${index}`
        link.run(APP, id, guide.id, `ws-earlier-${index}`)
      }
    })
    host.requests.send.mockResolvedValue(committed({ state: 'refused', reason: 'no_agent' }))
    expect(startOf(await confirm(draft))).toMatchObject({ state: 'applied', worker: 'not_started' })
    const uses = await call('resources.backlinks', { projectKey: APP, id: guide.id, limit: 100 })
    expect(uses).toMatchObject({ value: { total: 51 } })
    expect(await call('resources.list', { projectKey: APP })).toMatchObject({
      value: { starts: [{ kind: 'workstream', id: 'ws-1', name: 'App' }] }
    })
  })

  it('needs Workstreams to be on, new enough and allowed in the project', async () => {
    const guide = await shared()
    const denied = () => Promise.reject(new Error('scope_denied'))
    const answers: [string, () => ReturnType<typeof host.availability.check>][] = [
      ['not_enabled', async () => ({ available: false, reason: 'not_enabled' })],
      ['incompatible', async () => ({ available: false, reason: 'incompatible' })],
      ['not_granted', denied]
    ]
    for (const [reason, answer] of answers) {
      host.availability.check.mockResolvedValue({ available: true })
      const draft = startOf(await plan([guide], input))
      host.availability.check.mockImplementation(answer)
      expect(await confirm(draft)).toMatchObject(CHANGED)
      expect(await plan([guide], input)).toMatchObject({ code: 'start_unavailable' })
      expect(await call('starts.options', { projectKey: APP })).toMatchObject({
        value: { targets: { task: null, loop: null, workstream: reason } }
      })
    }
    expect(sends()).toBe(0)
  })
})

it('tells a paired device that work was started and where, and lets it start nothing', async () => {
  const guide = await shared()
  const draft = startOf(await plan([guide], { goal: 'Fix the secret merger page' }))
  host.sessions.launch.mockResolvedValue(LAUNCHED)
  await confirm(draft)
  const list = await call('starts.list', { projectKey: APP }, PAIRED)
  expect(list).toEqual({
    ok: true,
    value: {
      items: [
        {
          id: draft.id,
          target: 'task',
          placeName: 'app',
          state: 'applied',
          worker: 'started',
          instructions: 'unconfirmed',
          sentAt: START.getTime(),
          createdAt: START.getTime(),
          updatedAt: START.getTime()
        }
      ],
      nextCursor: null
    }
  })
  const read = [
    list,
    await call('resources.backlinks', { projectKey: APP, id: guide.id }, PAIRED),
    await call('resources.list', { projectKey: APP }, PAIRED),
    await call('resources.search', { query: 'guide' }, PAIRED)
  ]
  expect(JSON.stringify(read)).not.toMatch(/merger|session-1/)

  const { id, digest } = startOf(await plan([guide]))
  const one = { projectKey: APP, id }
  const writes: [string, object][] = [
    ['starts.options', { projectKey: APP }],
    ['starts.confirm', { ...one, digest }],
    ['starts.check', one],
    ['starts.cancel', one]
  ]
  for (const [command, input] of writes) {
    expect(await call(command, input, PAIRED), command).toMatchObject({ code: 'read_only' })
  }
  expect(sends()).toBe(1)
})

it('leaves nothing of the instructions on disk once a start is settled', async () => {
  const guide = await shared()
  const secret = 'The merger is on 4 May. '
  const goal = `Fix the login page\n${secret.repeat(200)}`
  const isOnDisk = () =>
    readdirSync(host.directory).some((file) =>
      readFileSync(join(host.directory, file)).includes(secret)
    )
  const started = startOf(await plan([guide], { goal }))
  expect(isOnDisk()).toBe(true)
  host.sessions.launch.mockResolvedValue(LAUNCHED)
  host.sessions.receipt.mockResolvedValue(RECEIPT)
  expect(startOf(await confirm(started))).toMatchObject({ state: 'applied' })
  expect(isOnDisk()).toBe(false)

  const canceled = startOf(await plan([guide], { goal }))
  expect(isOnDisk()).toBe(true)
  await cancel(canceled)
  expect(isOnDisk()).toBe(false)
})

it('keeps what was started and forgets what was not after a month', async () => {
  const guide = await shared()
  host.sessions.launch.mockResolvedValue(LAUNCHED)
  const started = startOf(await plan([guide]))
  await confirm(started)
  await cancel(startOf(await plan([guide])))
  const listed = async () => {
    const reply = await call('starts.list', { projectKey: APP })
    return JSON.stringify(reply).match(/stt_[0-9a-f-]+/g)
  }
  expect(await listed()).toHaveLength(2)
  later(31 * 24 * 60)
  const draft = startOf(await plan([guide]))
  expect(await listed()).toEqual([draft.id, started.id])

  await call('resources.unlink', {
    projectKey: APP,
    operationId: 'operation-forget-guide',
    id: guide.id,
    expectedRevision: guide.revision
  })
  expect(await confirm(draft)).toMatchObject(CHANGED)
  inStore((db) =>
    expect(db.prepare('SELECT COUNT(*) AS left FROM start_resources').get()).toEqual({ left: 0 })
  )
})
