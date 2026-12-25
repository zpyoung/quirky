import { describe, expect, it, vi } from 'vitest'
import type { AuthorizedResourceCatalog } from './authorized-resources'
import {
  ChatCapabilities,
  type GrantedCapability,
  type HarnessCapabilitySource,
  type HarnessCapabilitySources
} from './chat-capabilities'

const CHAT = {
  host: 'local',
  workspace: 'folder:notes',
  workspaceKind: 'folder',
  session: 'chat-1'
} as const
const { signal } = new AbortController()

const capability = (fields: Partial<GrantedCapability> = {}): GrantedCapability => ({
  id: 'show',
  group: 'issues',
  name: 'show',
  description: 'Show one issue',
  inputSchema: { type: 'object' },
  access: 'read',
  ...fields
})
const source = (capabilities: GrantedCapability[]): HarnessCapabilitySource => ({
  findable: async () => true,
  list: async () => ({ capabilities, complete: true }),
  read: async (_chat, id) => ({ kind: 'result', text: `read ${id}` })
})
const open = (sources: Partial<HarnessCapabilitySources>) =>
  new ChatCapabilities(CHAT, { plugins: null, ...sources }, () => {})

describe('granted capabilities', () => {
  it('names two tools that would share a name apart, whichever comes first', async () => {
    const one = capability({ id: 'one', group: 'acme.issues' })
    const other = capability({ id: 'other', group: 'acme_issues' })
    const names = async (entries: GrantedCapability[]) =>
      (await open({ plugins: source(entries) }).find('issue', null, signal)).capabilities
        .map(({ id, name }) => [id, name])
        .toSorted()

    const found = await names([one, other])
    expect(new Set(found.map(([, name]) => name)).size).toBe(2)
    expect(await names([other, one])).toEqual(found)
  })

  it('keeps a long name within what providers accept', async () => {
    const long = capability({ group: 'g'.repeat(80), name: 'n'.repeat(64) })
    const { capabilities } = await open({ plugins: source([long]) }).find('issue', null, signal)
    expect(capabilities[0]?.name).toMatch(/^[A-Za-z0-9_-]{64}$/)
  })

  it('says what it leaves out instead of offering it', async () => {
    const found = await open({
      plugins: source([
        capability({ id: 'close', name: 'close', description: 'Close an issue', access: 'write' }),
        capability({
          id: 'huge',
          name: 'huge',
          description: 'Search every issue',
          inputSchema: { type: 'object', description: 'x'.repeat(10_000) }
        })
      ])
    }).find('issue', null, signal)

    expect(found.capabilities).toEqual([])
    expect(found.withheld).toEqual(
      expect.arrayContaining([
        { name: 'quirky__issues__close', reason: 'makes-changes' },
        { name: 'quirky__issues__huge', reason: 'too-large' }
      ])
    )
  })

  it('answers from the sources that work, and says when one didn’t', async () => {
    const found = await open({
      plugins: source([capability()]),
      resources: {
        search: async () => {
          throw new Error('the catalog is down')
        },
        read: async () => null
      }
    }).find('issue', null, signal)

    expect(found.capabilities.map(({ name }) => name)).toEqual(['quirky__issues__show'])
    expect(found.complete).toBe(false)
  })
})

describe('a query that names a tool', () => {
  const entries = [
    capability({ id: 'show', name: 'show', description: 'Show one issue' }),
    capability({ id: 'list', name: 'list', description: 'List every issue' }),
    capability({ id: 'close', name: 'close', description: 'Close it', access: 'write' })
  ]

  it('finds only that one', async () => {
    const { capabilities } = await open({ plugins: source(entries) }).find(
      'quirky__issues__list',
      null,
      signal
    )
    expect(capabilities.map(({ id }) => id)).toEqual(['plugin:list'])
  })

  it('can follow one that matched nothing, which names the reads there are', async () => {
    const found = await open({ plugins: source(entries) }).find('release', null, signal)
    expect(found).toEqual({
      capabilities: [],
      withheld: [],
      others: [
        { name: 'quirky__issues__show', description: 'Show one issue' },
        { name: 'quirky__issues__list', description: 'List every issue' }
      ],
      complete: true
    })
  })
})

describe('the optional resource catalog', () => {
  const guide = {
    id: 'guide-1',
    name: 'release_guide',
    description: 'How a release is made',
    access: 'read',
    inputSchema: { type: 'object' }
  }
  const catalog = (resources: unknown[]) =>
    ({
      search: vi.fn(async () => ({ version: 1, resources })),
      read: vi.fn(async (): Promise<unknown> => ({
        ok: true,
        value: { text: 'Tag, then publish.' }
      }))
    }) satisfies AuthorizedResourceCatalog

  it('is asked for the chat’s own workspace and task, and reads what it found', async () => {
    const resources = catalog([guide])
    const chat = open({ resources })
    const { capabilities } = await chat.find('release', 'review', signal)

    expect(resources.search).toHaveBeenCalledWith(
      { chat: CHAT, task: 'review', query: 'release', limit: 32 },
      signal
    )
    expect(capabilities.map(({ name }) => name)).toEqual(['quirky__resource__release_guide'])
    await expect(chat.read(capabilities[0]?.id ?? '', {}, signal)).resolves.toEqual({
      kind: 'result',
      text: '{"text":"Tag, then publish."}'
    })
  })

  it.each([
    ['a grant', { grant: 'project:one' }],
    ['a method', { method: 'example.update' }],
    ['a consent', { approved: true }],
    ['write access', { access: 'write' }]
  ])('drops a hit that brings %s along', async (_what, claim) => {
    const found = await open({
      resources: catalog([
        { ...guide, ...claim },
        { ...guide, id: 'guide-2', name: 'plain_guide' }
      ])
    }).find('release', null, signal)

    expect(found.capabilities.map(({ name }) => name)).toEqual(['quirky__resource__plain_guide'])
    expect(found.complete).toBe(false)
  })

  it('keeps a hit from being read once the catalog refuses it', async () => {
    const resources = catalog([guide])
    const chat = open({ resources })
    const { capabilities } = await chat.find('release', null, signal)
    resources.read.mockResolvedValue({ ok: false, code: 'scope_denied', message: 'Revoked' })

    await expect(chat.read(capabilities[0]?.id ?? '', {}, signal)).resolves.toEqual({
      kind: 'refused',
      reason: 'not-granted',
      message: 'Revoked'
    })
  })

  it('offers nothing when no catalog is there', async () => {
    const chat = open({})
    expect(await chat.findable()).toBe(false)
    expect(await chat.find('release', null, signal)).toEqual({
      capabilities: [],
      withheld: [],
      others: [],
      complete: true
    })
    await expect(chat.read('resource:guide-1', {}, signal)).resolves.toEqual({
      kind: 'refused',
      reason: 'not-granted'
    })
  })
})
