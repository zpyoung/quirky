import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  captureConfirmResult,
  captureOpenResult,
  captureOrigin,
  captureReadResult,
  type CaptureOffer
} from '../../shared/plugins/capture-draft'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { PluginCaptures, type CapturesPort, type CaptureTarget } from './plugin-captures'
import { authorizeSource } from './plugin-source-identity'
import { sealedHandles } from './sealed-handle'

const PROJECT = 'project:service'
const FOLDER = 'folder:notes'
const MAIN = 'worktree:main'
const ROUTE = { name: 'captures.resolve', version: 1 }
const ARTIFACT = { kind: 'artifact', entry: 'plan.html', revision: 'r1' } as const
const chat = (id = 'answer-1', kind: 'message' | 'card' = 'message') =>
  ({ kind: 'chat', sessionId: 'chat-1', part: { kind, id } }) as const

let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'quirky-captures-'))
})
afterEach(() => rm(directory, { recursive: true, force: true }))

function plugin(id: string, contributes: object, requires: object, capabilities: string[] = []) {
  const pluginKey = `lab.${id}`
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
        id,
        name: id,
        version: '1.0.0',
        main: 'worker.mjs',
        engines: { quirky: '>=1.0.0' },
        requires: { commands: 1, projects: 1, invocation: 1, ...requires },
        capabilities: ['projects:read', ...capabilities].map((kind) => ({ kind })),
        contributes: { commands: [{ id: 'keep', title: 'Keep', internal: true }], ...contributes }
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

function reviewer(id: string, recordsFrom: string[] = ['lab.tracker']) {
  return plugin(
    id,
    {
      panels: [
        { id: 'review', title: 'Review', location: 'main', clientApi: 1, entry: 'review.html' }
      ],
      captureReview: { panel: 'review', title: 'Save to Library' },
      requests: recordsFrom.map((pluginKey) => ({ pluginKey, ...ROUTE }))
    },
    { captures: 1, 'panels.project': 1, requests: 1, availability: 1 },
    ['captures:review', 'requests:send']
  )
}

const tracker = (consumers: string[]) =>
  plugin(
    'tracker',
    { provides: [{ ...ROUTE, handler: 'resolveRecord', consumers }] },
    { requests: 1, availability: 1 }
  )

function captureHost() {
  const chats = new Map([['chat-1', { workspace: MAIN, parts: ['answer-1', 'flow:decision'] }]])
  const artifacts = new Map([['plan.html', 'r1']])
  const approved = new Map<string, ReturnType<typeof plugin>>()
  const worktrees = [
    { id: 'main', repoId: 'service', projectId: 'service' },
    { id: 'other', repoId: 'other', projectId: 'other' }
  ]
  const shown: CaptureTarget[] = []
  const grants: Record<string, string[]> = {
    'lab.library': [PROJECT, FOLDER],
    'lab.rival': [PROJECT, FOLDER],
    'lab.tracker': [PROJECT, FOLDER]
  }
  let clock = 1_000
  let duringRead = async () => {}
  const port: CapturesPort = {
    handles: sealedHandles(join(directory, 'key'), 'capture-source', captureOrigin),
    chatWorkspace: async (sessionId, part) => {
      const found = chats.get(sessionId)
      const workspace = !found || (part && !found.parts.includes(part.id)) ? null : found.workspace
      await duringRead()
      return workspace
    },
    artifact: async (entry, revision) => {
      const current = artifacts.get(entry)
      return current === undefined
        ? { state: 'missing' }
        : current === revision
          ? { state: 'available', expiresAt: 5_000 }
          : { state: 'changed' }
    },
    show: async (target) => {
      shown.push(target)
      return true
    }
  }
  const captures = new PluginCaptures({
    port,
    now: () => clock,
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
      worktrees,
      folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
      groups: []
    })
  })
  const as = (caller = reviewer('library')) => {
    const call = (method: 'read' | 'confirm' | 'open', input: object) =>
      captures.dispatch(caller, `captures.${method}`, input, () => {})
    return {
      offer: async (offer: Partial<CaptureOffer> & Pick<CaptureOffer, 'source'>) =>
        (
          await captures.offer(
            caller,
            { title: 'Rate limits', ...offer },
            (key) => approved.get(key) ?? null
          )
        ).captureId,
      read: async (captureId: string) =>
        captureReadResult.parse(await call('read', { projectKey: PROJECT, captureId })),
      confirm: async (captureId: string, projectKey = PROJECT) =>
        captureConfirmResult.parse(await call('confirm', { projectKey, captureId })),
      open: async (handle: string, projectKey = PROJECT) =>
        captureOpenResult.parse(
          await call('open', { projectKey, source: { kind: 'handle', handle } })
        ).result
    }
  }
  return {
    captures,
    as,
    approved,
    worktrees,
    chats,
    artifacts,
    grants,
    shown,
    wait: (ms: number) => {
      clock += ms
    },
    /** Runs once, after a chat was read and before its answer is used. */
    whileReading: (work: () => Promise<unknown>) => {
      duringRead = async () => {
        duringRead = async () => {}
        await work()
      }
    }
  }
}

const SOURCES: [string, Partial<CaptureOffer> & Pick<CaptureOffer, 'source'>, object][] = [
  [
    'a page, without the password in its address',
    { source: { kind: 'page', url: 'https://me:secret@example.com/limits' } },
    { source: { kind: 'page', url: 'https://example.com/limits' }, projectKey: null }
  ],
  [
    'a chat answer, without its escape sequences',
    { source: chat(), text: '\u001b[31mUse a bucket\u001b[0m' },
    { source: { kind: 'chat' }, projectKey: PROJECT, excerpt: { text: 'Use a bucket' } }
  ],
  [
    'a decision card',
    { source: chat('flow:decision', 'card'), title: 'Storage · decided' },
    { source: { kind: 'chat' }, title: 'Storage · decided' }
  ],
  [
    'selected terminal text',
    { source: { kind: 'terminal' }, workspaceId: MAIN, text: 'pnpm lint' },
    { source: { kind: 'terminal' }, projectKey: PROJECT, excerpt: { text: 'pnpm lint' } }
  ],
  [
    'an artifact, with the date it will be removed',
    { source: ARTIFACT },
    { source: { kind: 'artifact', expiresAt: 5_000 }, projectKey: null }
  ]
]

it.each(SOURCES)(
  'reviews %s, and keeps nothing once the review is closed',
  async (_, offer, draft) => {
    const host = captureHost()
    const library = host.as()
    const captureId = await library.offer(offer)
    expect(await library.read(captureId)).toMatchObject({ status: 'ready', draft })
    expect(await library.confirm(captureId)).toMatchObject({ status: 'ready', draft })

    host.captures.discard(captureId)
    expect(await library.read(captureId)).toEqual({ status: 'gone' })
    expect(await library.confirm(captureId)).toEqual({ status: 'gone' })
  }
)

it('never tells the plugin which chat it is, and always seals the same one the same way', async () => {
  const library = captureHost().as()
  const [first, again] = [
    await library.confirm(await library.offer({ source: chat() })),
    await library.confirm(await library.offer({ source: chat() }))
  ]
  expect(first).toMatchObject({ status: 'ready', handle: expect.any(String) })
  expect(again).toMatchObject({ handle: first.status === 'ready' ? first.handle : '' })
  expect(JSON.stringify(first)).not.toMatch(/chat-1|answer-1/)
})

it.each([
  ['a chat in a project it may not see', { source: chat() }],
  ['a message that is gone', { source: chat('answer-9') }],
  ['terminal text from another project', terminalIn('worktree:other', 'pnpm lint')],
  ['a terminal with nothing selected', terminalIn(MAIN, ' \n')],
  ['an artifact that was replaced', { source: { ...ARTIFACT, revision: 'r0' } }],
  ['a page that is not on the web', { source: { kind: 'page' as const, url: 'file:///etc/hosts' } }]
])('refuses %s before any review opens', async (name, offer) => {
  const host = captureHost()
  if (name.includes('may not see')) {
    host.chats.set('chat-1', { workspace: 'worktree:other', parts: ['answer-1'] })
  }
  await expect(host.as().offer(offer)).rejects.toThrow(/^(source_unavailable|unsupported_address)$/)
})

it('never hands a plugin a password or key, and still saves what leads back to its source', async () => {
  const library = captureHost().as()
  const text = 'export DB_PASSWORD=hunter2hunter2'
  await expect(library.offer(terminalIn(MAIN, text))).rejects.toThrow('credentials_refused')
  const page = { kind: 'page' as const, url: 'https://example.com/limits' }
  for (const source of [chat(), page]) {
    expect(await library.confirm(await library.offer({ source, title: text, text }))).toMatchObject(
      {
        status: 'ready',
        draft: { title: source.kind === 'page' ? 'example.com' : 'Chat', excerpt: null }
      }
    )
  }
})

it('takes nothing from a workspace whose project is not certain', async () => {
  const host = captureHost()
  host.worktrees.push({ id: 'main', repoId: 'other', projectId: 'other' })
  await expect(host.as().offer({ source: chat() })).rejects.toThrow('source_unavailable')
})

function terminalIn(workspaceId: string, text: string) {
  return { source: { kind: 'terminal' as const }, workspaceId, text }
}

it('will not save a source that was deleted, moved or changed during the review', async () => {
  const host = captureHost()
  const library = host.as()
  const answer = await library.offer({ source: chat() })
  expect(await library.confirm(answer, FOLDER)).toEqual({ status: 'other_project' })
  host.chats.set('chat-1', { workspace: 'folder:notes', parts: ['answer-1'] })
  expect(await library.confirm(answer)).toEqual({ status: 'source_missing' })
  host.chats.delete('chat-1')
  expect(await library.confirm(answer)).toEqual({ status: 'source_missing' })

  const plan = await library.offer({ source: ARTIFACT })
  host.artifacts.set('plan.html', 'r2')
  expect(await library.confirm(plan)).toEqual({ status: 'source_changed' })
  host.artifacts.delete('plan.html')
  expect(await library.confirm(plan)).toEqual({ status: 'source_missing' })
})

it('never saves the first pick when a second one replaced it while its source was read', async () => {
  const host = captureHost()
  const library = host.as()
  const first = await library.offer({ source: chat() })
  let second = ''
  host.whileReading(async () => {
    second = await library.offer({ source: { kind: 'page', url: 'https://example.com/' } })
  })
  expect(await library.confirm(first)).toEqual({ status: 'gone' })
  expect(await library.read(second)).toMatchObject({
    status: 'ready',
    draft: { captureId: second }
  })
})

it('drops the draft when its plugin loses the project, and keeps it from other plugins', async () => {
  const host = captureHost()
  const library = host.as()
  const rival = host.as(reviewer('rival'))
  const captureId = await library.offer({ source: chat() })
  expect(await rival.read(captureId)).toEqual({ status: 'gone' })

  host.whileReading(async () => {
    host.grants['lab.library'] = [FOLDER]
  })
  await expect(library.confirm(captureId)).rejects.toThrow('scope_denied')
  host.grants['lab.library'] = [PROJECT]
  expect(await library.read(captureId)).toEqual({ status: 'gone' })
})

it('forgets a review that was left open for an hour', async () => {
  const host = captureHost()
  const library = host.as()
  const captureId = await library.offer({ source: chat() })
  host.wait(60 * 60_000)
  expect(await library.confirm(captureId)).toEqual({ status: 'gone' })
})

it('takes a record only when both plugins declare the route and may use the project', async () => {
  const { captures, as, grants } = captureHost()
  const library = reviewer('library')
  const offer = { projectKey: PROJECT, title: 'Fix it', record: { type: 'issue', id: 'QRK-1' } }

  await expect(captures.offerRecord(library, tracker(['lab.rival']), offer)).rejects.toThrow(
    'scope_denied'
  )
  await expect(
    captures.offerRecord(reviewer('library', ['lab.rival']), tracker(['lab.library']), offer)
  ).rejects.toThrow('scope_denied')
  await expect(
    captures.offerRecord(library, tracker(['lab.library']), {
      ...offer,
      projectKey: 'project:other'
    })
  ).rejects.toThrow('scope_denied')

  const { captureId } = await captures.offerRecord(library, tracker(['lab.library']), offer)
  expect(await as().confirm(captureId)).toMatchObject({
    status: 'ready',
    draft: {
      projectKey: PROJECT,
      source: { kind: 'record', pluginKey: 'lab.tracker', type: 'issue', id: 'QRK-1' }
    }
  })
  // The running provider still holds the grant that its owner has withdrawn.
  grants['lab.tracker'] = [FOLDER]
  await expect(captures.offerRecord(library, tracker(['lab.library']), offer)).rejects.toThrow(
    'scope_denied'
  )
  grants['lab.tracker'] = [PROJECT]
  const offering = captures.offerRecord(library, tracker(['lab.library']), offer)
  grants['lab.tracker'] = [FOLDER]
  await expect(offering).rejects.toThrow('scope_denied')
  grants['lab.tracker'] = [PROJECT]
  grants['lab.library'] = [FOLDER]
  await expect(captures.offerRecord(library, tracker(['lab.library']), offer)).rejects.toThrow(
    'scope_denied'
  )
})

it('takes a record the app shows only from its own approved plugin, for the project it is shown in', async () => {
  const host = captureHost()
  const library = host.as()
  const source = {
    kind: 'record',
    pluginKey: 'lab.tracker',
    type: 'view',
    id: 'view_1',
    revision: '2'
  } as const
  const view = { source, workspaceId: MAIN }
  await expect(library.offer(view)).rejects.toThrow('source_unavailable')
  host.approved.set('lab.tracker', tracker(['lab.rival']))
  await expect(library.offer(view)).rejects.toThrow('scope_denied')

  host.approved.set('lab.tracker', tracker(['lab.library']))
  for (const workspaceId of [undefined, 'worktree:other']) {
    await expect(library.offer({ source, workspaceId })).rejects.toThrow('source_unavailable')
  }
  expect(await library.confirm(await library.offer(view))).toMatchObject({
    status: 'ready',
    draft: { projectKey: PROJECT, source }
  })
})

it('opens a saved source after a relaunch, for its own plugin and project only', async () => {
  const before = captureHost().as()
  const saved = await before.confirm(await before.offer({ source: chat() }))
  const handle = saved.status === 'ready' ? (saved.handle ?? '') : ''

  const host = captureHost()
  const library = host.as()
  expect(await library.open(handle)).toBe('opened')
  expect(host.shown).toEqual([{ ...chat(), workspaceId: MAIN }])
  expect(await library.open(handle, FOLDER)).toBe('missing')
  expect(await host.as(reviewer('rival')).open(handle)).toBe('missing')

  host.chats.set('chat-1', { workspace: MAIN, parts: [] })
  expect(await library.open(handle)).toBe('missing')
  expect(host.shown).toHaveLength(1)
  // The only file this leaves behind is the key.
  expect(await readFile(join(directory, 'key'))).toHaveLength(32)
})

it('still opens the chat of a decision whose card its workflow has cleared', async () => {
  const host = captureHost()
  const library = host.as()
  const saved = await library.confirm(
    await library.offer({ source: chat('flow:decision', 'card') })
  )
  host.chats.set('chat-1', { workspace: MAIN, parts: [] })
  expect(await library.open(saved.status === 'ready' ? (saved.handle ?? '') : '')).toBe('opened')
})
