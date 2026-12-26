import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TASK_RESOURCES } from '../../packages/plugin-sdk/resource-catalog-fixtures'
import type { PluginInvocation } from '../../shared/plugins/plugin-host-protocol'
import {
  resourceCatalogDescribeResult,
  resourceCatalogListResult,
  resourceCatalogReadResult
} from '../../shared/plugins/resource-catalog'
import {
  BUILD,
  catalogReaderManifest,
  FOLDER,
  liveResourceHost,
  OWNER,
  PROJECT,
  providerManifest,
  readerManifest,
  type LiveResourceHost,
  type LiveResourceReader
} from './live-resource-host.test-fixture'
import { RESOURCE_CATALOG_LIMITS } from './resource-catalog-attempts'

const CATALOG = {
  catalog: { description: 'How far one build came', key: { description: 'The build ID' } }
}
const STALE = { status: 'unavailable', reason: 'stale_handle' }

/** An agent in a terminal, which the host tells apart by its session. */
const agent = (session: string): PluginInvocation => ({
  kind: 'local-cli',
  subject: 'local',
  projectKeys: [PROJECT],
  source: {
    agent: 'claude',
    session: session.repeat(64),
    workspace: 'folder:notes'
  }
})
const ALPHA = agent('a')

let host: LiveResourceHost
let board: LiveResourceReader

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000 })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  host = liveResourceHost()
  host.install(providerManifest(CATALOG))
  board = host.install(catalogReaderManifest())
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** The catalog calls that one agent makes through a plugin's tools. */
function catalogOf(reader: LiveResourceReader, caller = ALPHA) {
  const call = (operation: string, input: object, check?: () => void) =>
    reader.call(`resourceCatalog.${operation}`, { projectKey: PROJECT, ...input }, caller, check)
  const list = async (input: object = {}) => {
    const page = resourceCatalogListResult.parse(await call('list', input))
    if (page.status !== 'listed') {
      throw new Error(page.reason)
    }
    return page
  }
  return {
    call,
    list,
    describe: async (input: object) =>
      resourceCatalogDescribeResult.parse(await call('describe', input)),
    read: async (input: object, check?: () => void) =>
      resourceCatalogReadResult.parse(await call('read', input, check)),
    async handle(input: object = {}) {
      const [entry] = (await list(input)).entries
      if (!entry) {
        throw new Error('nothing listed')
      }
      return entry.handle
    }
  }
}

describe('one catalog for each caller', () => {
  it('gives two agents only what their own plugin may read, with handles of their own', async () => {
    host.install({
      ...providerManifest(),
      contributes: {
        liveResources: [
          { ...providerManifest(CATALOG).contributes.liveResources[0], consumers: ['lab.board'] },
          {
            ...providerManifest(CATALOG).contributes.liveResources[0],
            type: 'deploy',
            handler: 'live.deploy',
            consumers: ['lab.rival']
          }
        ]
      }
    })
    const mine = catalogOf(board)
    const theirs = catalogOf(host.install(catalogReaderManifest('rival')))
    const [own, other] = [await mine.list(), await theirs.list()]
    expect(own).toMatchObject({ entries: [{ type: 'build', schema: 2 }], total: 1, next: null })
    expect(other).toMatchObject({ entries: [{ type: 'deploy' }], total: 1 })

    // A forbidden name and one that never existed look the same everywhere.
    const nothing = { status: 'listed', entries: [], total: 0, next: null }
    for (const query of ['deploy', 'nonsense', 'live.deploy', 'rival']) {
      expect(await mine.list({ query })).toEqual(nothing)
    }
    const forged = `res_${'A'.repeat(22)}`
    for (const handle of [other.entries[0]?.handle, forged]) {
      expect(await mine.describe({ handle })).toEqual(STALE)
      expect(await mine.read({ handle, key: BUILD.key })).toEqual(STALE)
    }
    const handle = await mine.handle()
    expect(await catalogOf(board, agent('b')).read({ handle, key: BUILD.key })).toEqual(STALE)
    expect(host.calls).toEqual([])
  })

  it('leaves out a type whose provider has no text for agents', async () => {
    host.install(providerManifest())
    expect(await catalogOf(board).list()).toMatchObject({ entries: [], total: 0 })
  })

  it.each([
    ['a job', { ...OWNER, kind: 'job' as const }, PROJECT],
    ['another plugin', { ...OWNER, kind: 'plugin' as const }, PROJECT],
    ['a consulted plugin', { ...OWNER, kind: 'consult' as const }, PROJECT],
    ["a project outside the caller's scope", ALPHA, FOLDER]
  ])('refuses %s', async (_name, caller, projectKey) => {
    await expect(catalogOf(board, caller).call('list', { projectKey })).rejects.toThrow(
      'scope_denied'
    )
  })

  it('refuses a plugin that reads live resources but never asked for a catalog', async () => {
    const plain = host.install(readerManifest())
    expect(await plain.open()).toMatchObject({ status: 'open' })
    await expect(catalogOf(plain).list()).rejects.toThrow('scope_denied')
  })

  it.each([
    { sql: 'SELECT 1' },
    { handle: '../../etc/passwd'.repeat(9) },
    { key: '/etc/passwd' },
    { fields: ['../secret'] },
    { method: 'jobs.enqueue' }
  ])('takes no %j', async (input) => {
    const catalog = catalogOf(board)
    const handle = await catalog.handle()
    await expect(catalog.call('read', { handle, key: BUILD.key, ...input })).rejects.toThrow()
    expect(host.calls).toEqual([])
  })

  it('offers a paired device only versions that may leave the host, without local paths', async () => {
    const device = { ...OWNER, kind: 'paired-device' as const, subject: 'phone' }
    expect(await catalogOf(board, device).list()).toMatchObject({ total: 0 })
    const versions = [
      { schema: 1, fields: ['title', 'status'], paired: true },
      { schema: 2, fields: ['title', 'status', 'cost', 'reviewer'] }
    ]
    host.install(providerManifest({ ...CATALOG, versions }))
    host.source.set(BUILD.key, { title: 'Built /Users/ada/service/app', status: 'done' })
    const phone = catalogOf(board, device)
    const answer = await phone.read({ handle: await phone.handle(), key: BUILD.key })
    expect(answer).toMatchObject({ status: 'read', schema: 1 })
    expect(JSON.stringify(answer)).not.toContain('ada')
  })
})

describe('reading a handle', () => {
  it('describes the key and fields, then gives the revision that a panel gets', async () => {
    const catalog = catalogOf(board)
    const handle = await catalog.handle({ query: 'BUILD far' })
    expect(await catalog.describe({ handle })).toMatchObject({
      status: 'described',
      provider: BUILD.provider,
      freshness: 'current',
      parameters: { properties: { key: { type: 'string' } }, required: ['key'] },
      fields: ['title', 'status', 'cost.micros', 'cost.currency', 'reviewer', 'steps.name'],
      moreFields: 0,
      revision: null
    })
    const answer = await catalog.read({ handle, key: BUILD.key, fields: ['status', 'cost.micros'] })
    const opened = await board.open()
    expect(answer).toMatchObject({
      status: 'read',
      revision: opened.status === 'open' && opened.frame.cursor,
      state: 'current',
      coverage: { state: 'complete', missing: [] },
      records: [{ id: 'summary', value: { status: 'running', cost: { micros: 1200 } } }],
      next: null,
      remaining: 0
    })
    expect(JSON.stringify(answer)).not.toMatch(/Nightly|USD/)
  })

  it('says why a read can’t be answered, and the same for an unknown and a forbidden field', async () => {
    const catalog = catalogOf(board)
    const handle = await catalog.handle()
    const reason = async (input: object) => {
      const answer = await catalog.read({ handle, ...input })
      return answer.status === 'unavailable' ? answer.reason : answer.status
    }
    expect(await reason({})).toBe('invalid_key')
    for (const field of ['nothing', 'status.inner']) {
      expect(await reason({ key: BUILD.key, fields: [field] })).toBe('unknown_field')
    }
    expect(host.calls).toEqual([])
    expect(await reason({ key: 'bld_gone' })).toBe('missing')
    expect(await reason({ key: BUILD.key, from: 'gone' })).toBe('unknown_record')
    host.hooks.answer = () => {
      throw new Error('ENOENT /Users/ada')
    }
    expect(await reason({ key: BUILD.key })).toBe('provider_failed')
  })

  it('marks an answer that its provider can’t vouch for', async () => {
    const catalog = catalogOf(board)
    host.hooks.answer = (request) => ({
      ...host.source.answer(request),
      freshness: { observedAt: 1, staleAt: 2 },
      coverage: { state: 'partial', missing: ['reviewer'] }
    })
    const input = { handle: await catalog.handle(), key: BUILD.key }
    expect(await catalog.read(input)).toMatchObject({
      state: 'stale',
      coverage: { state: 'partial', missing: ['reviewer'] }
    })
  })

  it.each<[string, () => void]>([
    ['the provider reloads', () => host.install(providerManifest(CATALOG))],
    ['the reader reloads', () => (board = host.install(catalogReaderManifest()))],
    [
      'the provider lets another plugin read instead',
      () => host.install(providerManifest({ ...CATALOG, consumers: ['lab.rival'] }))
    ],
    ['the provider is turned off', () => host.denied.add(BUILD.provider)],
    ['the provider loses the project', () => (host.grants[BUILD.provider] = [])]
  ])('fails closed once %s', async (_name, change) => {
    const handle = await catalogOf(board).handle()
    change()
    const catalog = catalogOf(board)
    expect(await catalog.describe({ handle })).toEqual(STALE)
    expect(await catalog.read({ handle, key: BUILD.key })).toEqual(STALE)
    expect(host.calls).toEqual([])
  })

  it('drops an answer when access or the command ends during the read', async () => {
    const catalog = catalogOf(board)
    const handle = await catalog.handle()
    const { answer } = host.hooks
    host.hooks.answer = (request) => {
      host.grants[BUILD.provider] = []
      return answer(request)
    }
    expect(await catalog.read({ handle, key: BUILD.key })).toEqual(STALE)

    host.grants[BUILD.provider] = [PROJECT]
    let hasEnded = false
    host.hooks.answer = (request) => {
      hasEnded = true
      return answer(request)
    }
    const read = catalog.read({ handle, key: BUILD.key }, () => {
      if (hasEnded) {
        throw new Error('stale_generation')
      }
    })
    await expect(read).rejects.toThrow('stale_generation')
  })
})

describe('bounds', () => {
  it('pages through a long catalog and a long resource within the size asked for', async () => {
    const eligible = Array.from({ length: 60 }, (_, index) => ({
      resource: { ...BUILD, key: `bld_${index}` }
    }))
    const maxBytes = 2048
    const catalog = catalogOf(board)
    const keys: unknown[] = []
    let cursor: string | null = null
    do {
      const page = await catalog.list({ eligible, limit: 50, maxBytes, ...(cursor && { cursor }) })
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(maxBytes)
      expect(page.total).toBe(60)
      keys.push(...page.entries.map(({ key }) => key))
      cursor = page.next
    } while (cursor)
    expect(keys).toEqual(eligible.map(({ resource }) => resource.key))

    const sizes = [100, 400, 300, 9_000, 250, 700, 600]
    host.hooks.answer = (request) => ({
      ...host.source.answer(request),
      records: sizes.map((size, index) => ({
        id: `step.${index}`,
        value: { title: 'é'.repeat(size / 2) }
      }))
    })
    const input = { handle: await catalog.handle(), key: BUILD.key, maxBytes }
    const ids: string[] = []
    let from: string | null = null
    do {
      const answer = await catalog.read({ ...input, ...(from && { from }) })
      if (answer.status !== 'read') {
        throw new Error(answer.reason)
      }
      expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThanOrEqual(maxBytes)
      ids.push(...answer.records.map(({ id }) => id))
      if (answer.oversized) {
        ids.push(`${answer.oversized.id} is too large`)
        expect(answer.oversized.bytes).toBeGreaterThan(9_000)
      }
      from = answer.next
    } while (from)
    expect(ids).toEqual(
      sizes.map((_, index) => (index === 3 ? 'step.3 is too large' : `step.${index}`))
    )
  })

  it('refuses a page of a list that changed', async () => {
    const eligible = ['bld_1', 'bld_2', 'bld_3'].map((key) => ({ resource: { ...BUILD, key } }))
    const catalog = catalogOf(board)
    const { next: cursor } = await catalog.list({ eligible, limit: 1 })
    for (const change of [{ eligible: eligible.slice(1) }, { query: 'build' }, { cursor: '1.x' }]) {
      await expect(catalog.list({ eligible, limit: 1, cursor, ...change })).rejects.toThrow(
        'stale_cursor'
      )
    }
  })

  it('makes a caller that keeps guessing wait, and nobody else', async () => {
    const catalog = catalogOf(board)
    const handle = await catalog.handle()
    const guess = { handle, key: 'bld_guess' }
    for (let count = 0; count < RESOURCE_CATALOG_LIMITS.refusals; count += 1) {
      expect(await catalog.read(guess)).toMatchObject({ reason: 'missing' })
    }
    const reads = host.calls.length
    const wait = { status: 'unavailable', reason: 'rate_limited', retryAfterMs: 60_000 }
    expect(await catalog.read({ handle, key: BUILD.key })).toEqual(wait)
    expect(await catalog.read({ handle, key: BUILD.key })).toEqual(wait)
    expect(host.calls).toHaveLength(reads)
    expect(await catalogOf(board, agent('b')).list()).toMatchObject({ total: 1 })
    vi.advanceTimersByTime(60_000)
    expect(await catalog.read({ handle, key: BUILD.key })).toMatchObject({ status: 'read' })
    expect(host.audited.filter(({ summary }) => summary.includes('rate_limited'))).toHaveLength(1)
  })

  it('logs who read which type but no key, query, project or content', async () => {
    const catalog = catalogOf(board)
    const handle = await catalog.handle({ query: 'came' })
    await catalog.read({ handle, key: BUILD.key })
    await catalog.read({ handle: 'res_forged', key: BUILD.key })
    expect(host.audited).toEqual([
      {
        ts: 1_000,
        actor: 'plugin:lab.board',
        method: 'resourceCatalog.list',
        summary: expect.stringMatching(/^caller=local-cli session=a{12} bytes=\d+$/),
        outcome: 'ok'
      },
      expect.objectContaining({
        summary: expect.stringMatching(/ resource=lab\.builds\/build bytes=\d+$/),
        outcome: 'ok'
      }),
      expect.objectContaining({
        summary: expect.stringMatching(/ reason=stale_handle bytes=\d+$/),
        outcome: 'error'
      })
    ])
    expect(JSON.stringify(host.audited)).not.toMatch(/bld_|came|service|Nightly/)
  })
})

describe('a task that may use only some resources', () => {
  const { onDemand, frozen, hidden, hiddenMarker } = TASK_RESOURCES
  const eligible = [onDemand, frozen]

  beforeEach(() => {
    host.source.set('bld_release', { title: 'Release', status: 'passed' })
    host.source.set(`bld_${hiddenMarker}`, { title: hiddenMarker, status: 'running' })
  })

  it('narrows the search, counts and fields without a sign of the rest', async () => {
    const catalog = catalogOf(board)
    const page = await catalog.list({ eligible })
    expect(page).toMatchObject({
      total: 2,
      entries: [
        { key: BUILD.key, schema: 2, freshness: 'current' },
        { key: 'bld_release', schema: 1, freshness: 'frozen' }
      ]
    })
    const [current, held] = page.entries
    expect(await catalog.list({ eligible, query: hiddenMarker })).toMatchObject({ total: 0 })
    const answers = [
      page,
      await catalog.describe({ eligible, handle: current?.handle }),
      await catalog.read({ eligible, handle: current?.handle }),
      await catalog.read({ eligible, handle: held?.handle })
    ]
    expect(answers[1]).toMatchObject({ parameters: { properties: {}, required: [] } })
    expect(answers[2]).toMatchObject({ status: 'read', key: BUILD.key })
    expect(answers[3]).toMatchObject({
      revision: frozen.at,
      records: [{ id: 'summary', value: { status: 'passed' } }]
    })
    expect(JSON.stringify([answers, host.audited])).not.toMatch(
      new RegExp(`${hiddenMarker}|Release`)
    )
    const reads = host.calls.length
    const elsewhere = { eligible, handle: current?.handle, key: hidden.resource.key }
    expect(await catalog.read(elsewhere)).toMatchObject({ reason: 'invalid_key' })
    const beyond = { eligible, handle: held?.handle, fields: ['title'] }
    expect(await catalog.read(beyond)).toMatchObject({ reason: 'unknown_field' })
    expect(host.calls).toHaveLength(reads)
  })

  it('fails a held revision once the resource moved on, and a handle that left the list', async () => {
    const catalog = catalogOf(board)
    const { entries } = await catalog.list({ eligible })
    const [current, held] = entries
    host.source.set('bld_release', { title: 'Release', status: 'failed' })
    expect(await catalog.read({ eligible, handle: held?.handle })).toMatchObject({
      reason: 'revision_changed'
    })
    expect(await catalog.read({ eligible: [frozen], handle: current?.handle })).toEqual(STALE)
    expect(await catalog.read({ handle: current?.handle, key: BUILD.key })).toEqual(STALE)
  })

  it('adds nothing that the plugin may not read', async () => {
    const catalog = catalogOf(board)
    const { resource } = onDemand
    const beyond = [
      { resource: { ...resource, provider: 'lab.elsewhere' } },
      { resource: { ...resource, type: 'deploy' } },
      { resource: { ...frozen.resource, projectKey: FOLDER } },
      { resource: { ...frozen.resource, hostId: 'ssh:box' } },
      { resource, fields: ['secret'] }
    ]
    expect(await catalog.list({ eligible: beyond })).toMatchObject({ entries: [], total: 0 })
    expect(await catalog.list({ eligible: [] })).toMatchObject({ entries: [], total: 0 })
  })

  it('keeps the whole catalog for a task without a list', async () => {
    const catalog = catalogOf(board)
    const { entries, total } = await catalog.list()
    expect(total).toBe(1)
    expect(entries[0]).not.toHaveProperty('key')
    const read = { handle: entries[0]?.handle, key: hidden.resource.key }
    expect(await catalog.read(read)).toMatchObject({ status: 'read' })
  })
})

describe('a task policy over the catalog', () => {
  const { onDemand, frozen, hiddenMarker } = TASK_RESOURCES
  let policySessions = 0

  beforeEach(() => {
    host.source.set('bld_release', { title: 'Release', status: 'passed' })
    host.source.set(`bld_${hiddenMarker}`, { title: hiddenMarker, status: 'running' })
  })

  it('never offers a human-only resource, not even as a count', async () => {
    const catalog = catalogOf(board, agent(`policy-${++policySessions}`))
    const eligible = [{ ...onDemand, policy: 'human-only' as const }, frozen]
    const page = await catalog.list({ eligible })
    expect(page).toMatchObject({ total: 1 })
    expect(page.entries[0]?.key).toBe('bld_release')
  })

  it('retrieves a reference by relevance with revision provenance, never upfront', async () => {
    const catalog = catalogOf(board, agent(`policy-${++policySessions}`))
    const eligible = [{ ...onDemand, policy: 'reference' as const }]
    const found = await catalog.list({ eligible, query: 'build' })
    expect(found).toMatchObject({ total: 1 })
    const [entry] = found.entries
    const read = await catalog.read({ eligible, handle: entry?.handle })
    expect(read).toMatchObject({ status: 'read', revision: expect.anything() })
    if (read.status === 'read') {
      expect(read.revision).toBeTruthy()
    }
  })

  it('passes required and evidence only at an approved frozen revision', async () => {
    const catalog = catalogOf(board, agent(`policy-${++policySessions}`))
    // Without an approved frozen revision neither policy is offered at all.
    expect(
      await catalog.list({ eligible: [{ ...onDemand, policy: 'required' as const }] })
    ).toMatchObject({
      total: 0
    })
    expect(
      await catalog.list({ eligible: [{ ...onDemand, policy: 'evidence' as const }] })
    ).toMatchObject({
      total: 0
    })
    const evidenceNow = [{ ...frozen, policy: 'evidence' as const }]
    const page = await catalog.list({ eligible: evidenceNow })
    expect(page).toMatchObject({ total: 1, entries: [{ freshness: 'frozen' }] })
    const [entry] = page.entries
    expect(await catalog.read({ eligible: evidenceNow, handle: entry?.handle })).toMatchObject({
      status: 'read',
      revision: frozen.at
    })
    host.source.set('bld_release', { title: 'Release', status: 'failed' })
    expect(await catalog.read({ eligible: evidenceNow, handle: entry?.handle })).toMatchObject({
      reason: 'revision_changed'
    })
  })

  it('invalidates a handle when the policy changes after it was offered', async () => {
    const catalog = catalogOf(board, agent(`policy-${++policySessions}`))
    const page = await catalog.list({ eligible: [onDemand] })
    const [entry] = page.entries
    const changed = [{ ...onDemand, policy: 'reference' as const }]
    expect(await catalog.read({ eligible: changed, handle: entry?.handle })).toEqual(STALE)
  })
})
