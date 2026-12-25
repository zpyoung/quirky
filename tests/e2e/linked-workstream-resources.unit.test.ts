import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Context, FileReferenceInspection, Invocation } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import { associationSchema } from '../../plugins/project-resources/src/association'
import { resourceEntrySchema } from '../../plugins/project-resources/src/resource-entry'
import projectResources from '../../plugins/project-resources/src/worker'
import { scopeGetResult } from '../../plugins/workstreams/src/contracts/scope-v1'
import { WorkstreamsDb } from '../../plugins/workstreams/src/store/workstreams-db'
import workstreams from '../../plugins/workstreams/src/worker'
import type { ValidDiscoveredPlugin } from '../../src/main/plugins/plugin-discovery'
import { sendPluginRequest, verifyPluginRequest } from '../../src/main/plugins/plugin-requests'
import { pluginManifestSchema } from '../../src/shared/plugins/plugin-manifest'

const SERVICE = 'project:service'
const WEB = 'project:web'
const RESOURCES = 'quirky.project-resources'
const WORKSTREAMS = 'quirky.workstreams'
const PIPELINES = 'quirky.pipelines'
const PAGE = 'https://example.com/runner-costs'
const phone: Invocation = { kind: 'paired-device', subject: 'phone', projectKeys: [SERVICE] }
const cleanups: (() => void)[] = []
afterEach(() => {
  projectResources.dispose?.()
  workstreams.dispose?.()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

function discovered(id: string): ValidDiscoveredPlugin {
  const file = readFileSync(`plugins/${id}/quirky-plugin.json`, 'utf8')
  return {
    manifest: pluginManifestSchema.parse(JSON.parse(file.replaceAll('__FIRST_V2_HOST__', '2.0.0'))),
    pluginKey: `quirky.${id}`,
    projectScopes: [SERVICE, WEB],
    rootDir: '',
    isDev: false,
    contentHash: null,
    consentFingerprint: id,
    generation: 'one'
  }
}
const handlersOf = ({ manifest: { contributes } }: ValidDiscoveredPlugin) => [
  ...contributes.commands.filter(({ openPanel }) => !openPanel).map(({ id }) => id),
  ...(contributes.provides ?? []).map(({ handler }) => handler)
]

const linksSchema = z.object({
  ok: z.literal(true),
  value: z.object({
    items: z.array(
      z.object({
        id: z.string(),
        basis: z.string(),
        subject: z.object({ id: z.string(), name: z.string() }),
        purpose: z.string(),
        note: z.string().nullable(),
        revision: z.number()
      })
    )
  }),
  canLink: z.boolean()
})
const associationsSchema = z.object({
  ok: z.literal(true),
  value: z.object({
    items: z.array(z.object({ association: associationSchema, state: z.string() }))
  })
})
const createdSchema = z.object({
  status: z.literal('created'),
  workstream: z.object({ id: z.string(), revision: z.number() })
})
const savedSchema = z.object({
  ok: z.literal(true),
  value: z.object({ entry: resourceEntrySchema })
})

/** Both shipped workers and manifests, joined by the host's own request routing. */
async function setup() {
  const directory = mkdtempSync(join(tmpdir(), 'linked-resources-'))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  for (const pluginKey of [RESOURCES, WORKSTREAMS]) {
    mkdirSync(join(directory, pluginKey))
  }
  const enabled = new Map(
    ['project-resources', 'workstreams', 'pipelines'].map((id) => [`quirky.${id}`, discovered(id)])
  )
  const find = (key: string) => enabled.get(key)
  const required = (key: string) => {
    const plugin = find(key)
    if (!plugin) {
      throw new Error(`${key} is off`)
    }
    return plugin
  }
  const shipped = { [RESOURCES]: projectResources, [WORKSTREAMS]: workstreams }
  const load = async (key: keyof typeof shipped) =>
    preparePlugin(shipped[key], handlersOf(required(key)))
  const running = { [RESOURCES]: await load(RESOURCES), [WORKSTREAMS]: await load(WORKSTREAMS) }
  const connection = { lost: false }
  const disk: { file: FileReferenceInspection } = { file: { state: 'available', item: 'file' } }
  let homes = 0

  const context = (pluginKey: string, invocation: Context['invocation']) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the commands exercised here use only these supplied host capabilities.
    ({
      invocation,
      profile: { directory: async () => ({ path: join(directory, pluginKey), generation: 'one' }) },
      projects: {
        catalog: async () => ({
          approved: find(pluginKey)?.projectScopes ?? [],
          projects: [
            { id: 'service', displayName: 'Service', sourceRepoIds: ['service'] },
            { id: 'web', displayName: 'Web', sourceRepoIds: ['web'] }
          ],
          repos: [
            { id: 'service', projectGroupId: null },
            { id: 'web', projectGroupId: null }
          ],
          groups: [],
          folders: [],
          worktrees: ['one', 'two'].map((name) => ({
            id: `service::/work/${name}`,
            repoId: 'service',
            projectId: 'service'
          })),
          detached: []
        })
      },
      fileReferences: {
        inspect: async ({ references }: { references: object[] }) => ({
          results: references.map(() => disk.file)
        })
      },
      workspaces: {
        createFolder: async () => ({
          status: 'created',
          workspaceId: `folder:home-${(homes += 1)}`,
          hostId: 'local',
          path: join(directory, `home-${homes}`),
          createdFiles: []
        }),
        inspect: async () => ({
          exists: true,
          reachable: true,
          kind: 'git',
          branch: null,
          headOid: null,
          dirty: false,
          dirtyPaths: [],
          unpushedCommits: 0,
          merged: false,
          activeSessions: 0
        })
      },
      requests: {
        send: (request: unknown) => send(pluginKey, request),
        verify: async (request: unknown) =>
          verifyPluginRequest(required(pluginKey), request, find, () => true)
      }
    }) as unknown as Context

  async function send(callerKey: string, request: unknown): Promise<unknown> {
    if (connection.lost) {
      throw new Error('peer_offline')
    }
    return sendPluginRequest(
      required(callerKey),
      request,
      find,
      () => true,
      async (provider) => ({
        commands: [],
        lastActivityAt: () => 0,
        deliverEvent: () => {},
        inFlightCount: () => 0,
        dispose: async () => {},
        kill: () => {},
        onExit: () => {},
        invokeCommand: (id, input, invocation) =>
          running[provider.pluginKey === RESOURCES ? RESOURCES : WORKSTREAMS](
            id,
            context(provider.pluginKey, invocation),
            input
          )
      })
    )
  }

  const owner: Invocation = { kind: 'desktop', subject: 'owner', projectKeys: [SERVICE, WEB] }
  let operations = 0
  const operationId = () => `operation-${(operations += 1)}`
  const resources = (command: string, input: object, projectKey = SERVICE) =>
    running[RESOURCES](command, context(RESOURCES, owner), { projectKey, ...input })
  const panel = (action: string, payload: object, projectKey = SERVICE, caller = owner) =>
    running[WORKSTREAMS]('panel.action', context(WORKSTREAMS, caller), {
      projectKey,
      action,
      payload
    })
  const section = (workstreamId: string, projectKey = SERVICE, caller = owner) =>
    running[WORKSTREAMS]('panel.read', context(WORKSTREAMS, caller), {
      projectKey,
      view: 'resources',
      workstreamId
    })
  function stored<T>(read: (db: WorkstreamsDb) => T): T {
    const db = new WorkstreamsDb(join(directory, WORKSTREAMS, 'workstreams.db'))
    try {
      return read(db)
    } finally {
      db.close()
    }
  }

  return {
    enabled,
    connection,
    disk,
    operationId,
    resources,
    panel,
    section,
    async reload(key: keyof typeof shipped) {
      shipped[key].dispose?.()
      enabled.set(key, { ...required(key), generation: 'two' })
      running[key] = await load(key)
    },
    async create(name: string, projectKey = SERVICE) {
      return createdSchema.parse(await panel('workstream.create', { name }, projectKey)).workstream
    },
    async save(url: string, projectKey = SERVICE) {
      const input = { operationId: operationId(), target: { kind: 'url', url }, label: 'Costs' }
      return savedSchema.parse(await resources('resources.save', input, projectKey)).value.entry
    },
    links: async (workstreamId: string) => linksSchema.parse(await section(workstreamId)),
    async associations(id: string) {
      const input = { subject: { kind: 'resource', id } }
      return associationsSchema.parse(await resources('associations.list', input)).value.items
    },
    /** Everything Workstreams knows about its scopes, and who holds each workspace. */
    scopes: () =>
      stored((db) => ({
        records: db.listWorkstreams(SERVICE, { includeArchived: true, includeRestricted: true }),
        claims: ['one', 'two'].map((name) =>
          db.findWorkspaceHolder(`worktree:service::/work/${name}`)
        )
      })),
    /** What Pipelines reads before it runs anything. */
    async scope(scopeId: string) {
      const request = { pluginKey: WORKSTREAMS, projectKey: SERVICE, name: 'scope.get', version: 1 }
      const answer = await send(PIPELINES, { ...request, input: { scopeId } })
      return z.object({ result: scopeGetResult }).parse(answer).result
    },
    claimRows: () => {
      const db = new DatabaseSync(join(directory, WORKSTREAMS, 'workstreams.db'))
      try {
        return db
          .prepare('SELECT workspace_id, workstream_id FROM active_workspace_claims ORDER BY 1')
          .all()
      } finally {
        db.close()
      }
    }
  }
}

it('keeps one resource linked to two Workstreams apart from their members, claims and cleanup', async () => {
  const host = await setup()
  const entry = await host.save(PAGE)
  const [first, second] = [await host.create('Checkout cutover'), await host.create('Runner costs')]
  for (const [{ id, revision }, name] of [
    [first, 'one'],
    [second, 'two']
  ] as const) {
    expect(
      await host.panel('member.attach', {
        workstreamId: id,
        expectedRevision: revision,
        workspaceId: `worktree:service::/work/${name}`,
        label: name
      })
    ).toMatchObject({ ok: true })
  }
  const before = host.scopes()
  const claims = host.claimRows()
  const scope = await host.scope(first.id)
  expect(scope).toMatchObject({ found: true, snapshot: { active: true } })
  expect(before.claims).toEqual([first.id, second.id])

  const subject = { kind: 'resource', id: entry.id }
  const request = {
    workstreamId: first.id,
    operationId: host.operationId(),
    subject,
    purpose: 'Rollback plan',
    note: 'Step four'
  }
  const linked = await host.panel('resource.link', request)
  expect(linked).toMatchObject({ ok: true, value: { status: 'linked' } })
  expect(await host.panel('resource.link', request)).toEqual(linked)
  expect(
    await host.resources('associations.link', {
      operationId: host.operationId(),
      subject,
      target: { kind: 'workstream', id: second.id },
      purpose: 'July baseline',
      note: 'Page two'
    })
  ).toMatchObject({ ok: true, value: { status: 'linked' } })
  expect(await host.links(first.id)).toMatchObject({
    value: { items: [{ basis: 'linked', note: 'Step four', subject: { id: entry.id } }] },
    canLink: true
  })
  expect(await host.links(second.id)).toMatchObject({ value: { items: [{ note: 'Page two' }] } })
  expect(host.scopes()).toEqual(before)
  expect(host.claimRows()).toEqual(claims)
  expect(await host.scope(first.id)).toEqual(scope)

  const { preview } = z
    .object({ preview: z.object({ previewId: z.string() }) })
    .parse(await host.panel('close.preview', { workstreamId: first.id }))
  expect(
    await host.panel('close.commit', { workstreamId: first.id, previewId: preview.previewId })
  ).toMatchObject({ status: 'archived' })
  const stateOf = async (id: string) =>
    (await host.associations(entry.id)).find(({ association }) => association.target.id === id)
      ?.state
  expect([await stateOf(first.id), await stateOf(second.id)]).toEqual(['archived', 'active'])
  const kept = await host.links(first.id)
  expect(kept).toMatchObject({ value: { items: [{ note: 'Step four' }] }, canLink: false })
  expect(
    await host.panel('resource.link', { ...request, operationId: host.operationId() })
  ).toEqual({ ok: false, code: 'target_closed' })

  expect(await host.panel('workstream.reopen', { workstreamId: first.id })).toMatchObject({
    ok: true
  })
  expect(await stateOf(first.id)).toBe('active')
  expect((await host.links(first.id)).value).toEqual(kept.value)
  const parts = ({ records }: typeof before) =>
    new Map(records.map(({ id, members, createdResources }) => [id, { members, createdResources }]))
  expect(parts(host.scopes())).toEqual(parts(before))
  expect(host.claimRows()).toEqual(claims)

  const reopened = host.scopes()
  const [link] = kept.value.items
  const unlink = { workstreamId: first.id, id: link!.id, expectedRevision: link!.revision }
  expect(
    await host.panel('resource.unlink', { ...unlink, operationId: host.operationId() })
  ).toMatchObject({ ok: true })
  expect((await host.links(first.id)).value.items).toEqual([])
  expect(await host.associations(entry.id)).toMatchObject([
    { state: 'active', association: { target: { id: second.id }, note: 'Page two', revision: 1 } }
  ])
  expect(await host.resources('resources.list', {})).toMatchObject({ value: { items: [entry] } })
  expect(host.scopes()).toEqual(reopened)
  expect(host.claimRows()).toEqual(claims)
})

it('tells each linked Workstream once that a file changed, and leaves the rest to it', async () => {
  const host = await setup()
  const saved = {
    state: 'available',
    item: 'file',
    seen: 'b25l',
    revision: 'a'.repeat(64)
  } as const
  host.disk.file = saved
  const { entry } = savedSchema.parse(
    await host.resources('resources.save', {
      operationId: host.operationId(),
      target: { kind: 'project-path', path: 'docs/plan.md', item: 'file' }
    })
  ).value
  const linked = [await host.create('Checkout cutover'), await host.create('Runner costs')]
  await host.create('Unrelated')
  for (const { id } of linked) {
    await host.panel('resource.link', {
      workstreamId: id,
      operationId: host.operationId(),
      subject: { kind: 'resource', id: entry.id },
      purpose: 'Baseline'
    })
  }
  const before = host.scopes()
  const scope = await host.scope(linked[0]!.id)
  host.disk.file = { ...saved, state: 'changed', reason: 'edited', revision: 'b'.repeat(64) }
  const check = () => host.resources('resources.check', { ids: [entry.id] })
  await check()
  await check()

  const after = host.scopes()
  const notices = ({ records }: typeof before) =>
    records
      .filter(({ activity }) => activity.some(({ payload }) => payload?.resourceChange))
      .map(({ id, activity }): [string, unknown[]] => [
        id,
        activity.flatMap(({ payload }) => (payload?.resourceChange ? [payload.resourceChange] : []))
      ])
  const change = {
    resource: { id: entry.id, name: 'docs/plan.md' },
    change: 'changed',
    reason: 'edited',
    bindingRevision: 1,
    sourceRevision: 'a'.repeat(64),
    observedRevision: 'b'.repeat(64)
  }
  expect(notices(before)).toEqual([])
  expect(new Map(notices(after))).toEqual(
    new Map(linked.map(({ id }): [string, unknown[]] => [id, [change]]))
  )
  const work = ({ records, claims }: typeof before) => ({
    claims,
    records: records.map(({ activity: _activity, ...record }) => record)
  })
  expect(work(after)).toEqual(work(before))
  expect(await host.scope(linked[0]!.id)).toEqual(scope)
  expect(await host.section(linked[0]!.id)).toMatchObject({
    value: { items: [{ health: { state: 'changed', reason: 'edited' } }] }
  })
  expect(await host.section(linked[0]!.id, SERVICE, phone)).toMatchObject({
    value: { items: [{ health: { state: 'changed', reason: null } }] }
  })
})

it('shows only what each project was granted, and finds links again after a reload or a lost host', async () => {
  const host = await setup()
  const entry = await host.save(PAGE)
  const hidden = await host.save(PAGE, WEB)
  const mine = await host.create('Checkout cutover')
  const theirs = await host.create('Unannounced', WEB)
  const link = (workstreamId: string, id: string, projectKey = SERVICE) =>
    host.panel(
      'resource.link',
      {
        workstreamId,
        operationId: host.operationId(),
        subject: { kind: 'resource', id },
        purpose: 'Baseline'
      },
      projectKey
    )
  expect(await link(mine.id, entry.id)).toMatchObject({ ok: true })
  expect(await link(theirs.id, hidden.id, WEB)).toMatchObject({ ok: true })
  expect(await link(mine.id, hidden.id)).toEqual({ ok: false, code: 'not_found' })
  expect(await link(theirs.id, entry.id)).toEqual({ ok: false, code: 'target_missing' })
  expect(
    await host.resources('associations.link', {
      operationId: host.operationId(),
      subject: { kind: 'resource', id: entry.id },
      target: { kind: 'workstream', id: theirs.id },
      purpose: 'Baseline',
      note: null
    })
  ).toMatchObject({ ok: false, code: 'target_missing' })
  const uses = await host.resources('resources.backlinks', { id: entry.id })
  expect(uses).toMatchObject({ value: { items: [{ name: 'Checkout cutover' }], total: 1 } })
  expect(await host.section(theirs.id)).toEqual({ ok: false, code: 'target_missing' })

  const before = await host.links(mine.id)
  expect(await host.section(mine.id, SERVICE, phone)).toMatchObject({
    value: before.value,
    canEdit: false,
    canLink: false
  })
  await expect(host.section(theirs.id, WEB, phone)).rejects.toThrow('scope_denied')
  const change = { workstreamId: mine.id, id: before.value.items[0]!.id, expectedRevision: 1 }
  await expect(
    host.panel('resource.unlink', { ...change, operationId: host.operationId() }, SERVICE, phone)
  ).rejects.toThrow('scope_denied')

  host.connection.lost = true
  expect(await host.section(mine.id)).toEqual({ ok: false, code: 'unreachable' })
  expect(await host.associations(entry.id)).toMatchObject([{ state: 'unavailable' }])
  host.connection.lost = false
  await host.reload(RESOURCES)
  await host.reload(WORKSTREAMS)
  expect(await host.links(mine.id)).toEqual(before)
  expect(await host.associations(entry.id)).toMatchObject([{ state: 'active' }])

  const provider = host.enabled.get(RESOURCES)!
  host.enabled.set(RESOURCES, { ...provider, projectScopes: [WEB] })
  expect(await host.section(mine.id)).toEqual({ ok: false, code: 'unavailable' })
  host.enabled.set(RESOURCES, provider)
  expect(await host.links(mine.id)).toEqual(before)
})

it('shows a paired device what a person wrote about a link without its host paths', async () => {
  const host = await setup()
  const entry = await host.save(PAGE)
  const { id } = await host.create('Checkout cutover')
  const written = {
    purpose: 'Compare with /Users/zoe/costs.csv',
    // Cut in the middle, the rest of this path would no longer look like one.
    note: `${'a '.repeat(147)}/Users/zoe/baseline.csv`
  }
  const subject = { kind: 'resource', id: entry.id }
  const request = { workstreamId: id, operationId: host.operationId(), subject, ...written }
  expect(await host.panel('resource.link', request)).toMatchObject({ ok: true })

  expect(await host.links(id)).toMatchObject({
    value: { items: [{ purpose: written.purpose, note: expect.stringContaining('/Users') }] }
  })
  const seen = await host.section(id, SERVICE, phone)
  expect(seen).toMatchObject({ value: { items: [{ purpose: 'Compare with [redacted-path]' }] } })
  expect(JSON.stringify(seen)).not.toMatch(/\/Users|zoe/)
})

it('creates and closes a Workstream while Project Resources is off', async () => {
  const host = await setup()
  host.enabled.delete(RESOURCES)
  const { id } = await host.create('On its own')
  expect(await host.section(id)).toEqual({ ok: false, code: 'unavailable' })
  const { preview } = z
    .object({ preview: z.object({ previewId: z.string() }) })
    .parse(await host.panel('close.preview', { workstreamId: id }))
  expect(
    await host.panel('close.commit', { workstreamId: id, previewId: preview.previewId })
  ).toMatchObject({ status: 'archived', resources: [{ action: 'kept' }] })
})
