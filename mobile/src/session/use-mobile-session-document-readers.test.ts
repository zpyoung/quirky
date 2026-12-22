import { describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHook } from '../test-support/mounted-react'
import { performHookAction } from '../test-support/rpc-recording/hook-mount'
import { mountFixture } from '../test-support/rpc-recording/recorder-fixture-shape'
import { rpcFail, rpcOk } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import type { MarkdownDocState } from './mobile-session-route-types'
import { useMobileSessionDocumentReaders } from './use-mobile-session-document-readers'

type ReadersScope = Parameters<typeof useMobileSessionDocumentReaders>[0]
type Readers = ReturnType<typeof useMobileSessionDocumentReaders>

function readTabResult(extra: Record<string, unknown> = {}): RpcResponse {
  return rpcOk({
    tabId: 'tab-md',
    content: '# head',
    version: 'content:6:0',
    isDirty: false,
    editable: false,
    readOnlyReason: 'file_too_large',
    ...extra
  })
}

const RENDERER_DOWN = rpcFail('renderer_unavailable', 'runtime_error')
const TAB_GONE = rpcFail('No such tab', 'tab_not_found')

function readyMarkdown(
  content: string,
  extra: Partial<Extract<MarkdownDocState, { status: 'ready' }>> = {}
): Extract<MarkdownDocState, { status: 'ready' }> {
  return {
    status: 'ready',
    content,
    localContent: content,
    baseVersion: 'v1',
    isDirty: false,
    editable: true,
    stale: false,
    ...extra
  }
}

/** `initial` is the document already on screen, if any. */
function mountMarkdownReads(
  initial: MarkdownDocState | null,
  sendRequest: (method: string) => RpcResponse | Promise<RpcResponse>
) {
  let docs = new Map<string, MarkdownDocState>(initial ? [['tab-md', initial]] : [])
  const published: MarkdownDocState[] = []
  const scope = mountFixture<ReadersScope>({
    worktreeId: 'wt-1',
    markdownDocsRef: {
      get current() {
        return docs
      }
    },
    client: { sendRequest: vi.fn(async (method: string) => sendRequest(method)) },
    setMarkdownDocs: (update) => {
      const next = typeof update === 'function' ? update(docs) : update
      const doc = next.get('tab-md')
      if (doc && doc !== docs.get('tab-md')) {
        published.push(doc)
      }
      docs = next
    },
    setFileDocs: () => {}
  })
  const readers = mountHook(() => useMobileSessionDocumentReaders(scope), undefined)
  const tab = mountFixture<Parameters<Readers['readMarkdownTab']>[0]>({
    type: 'markdown',
    id: 'tab-md',
    relativePath: 'README.md',
    isDirty: false
  })
  return {
    published,
    get docs() {
      return docs
    },
    get doc() {
      return docs.get('tab-md')
    },
    read: () => performHookAction(() => readers.current.readMarkdownTab(tab))
  }
}

async function readMarkdown(reply: RpcResponse) {
  const harness = mountMarkdownReads(null, () => reply)
  await harness.read()
  return harness.doc
}

describe('useMobileSessionDocumentReaders markdown reads', () => {
  it.each([
    [
      'shows an older desktop refusing an oversize file as too large',
      rpcFail('file_too_large', 'runtime_error'),
      'File too large for mobile preview'
    ],
    ['keeps the generic message for an unknown refusal', TAB_GONE, "Couldn't load markdown"]
  ])('%s', async (_name, reply, message) => {
    expect(await readMarkdown(reply)).toEqual({ status: 'error', message })
  })

  it('carries a truncated prefix and the full size into the document', async () => {
    const doc = await readMarkdown(readTabResult({ truncated: true, byteLength: 3_000_000 }))
    expect(doc).toMatchObject({
      status: 'ready',
      content: '# head',
      editable: false,
      truncated: true,
      byteLength: 3_000_000
    })
  })

  it('adds no truncation fields for a whole document', async () => {
    const doc = await readMarkdown(readTabResult())
    expect(doc).toMatchObject({ status: 'ready', content: '# head' })
    expect(doc).not.toHaveProperty('truncated')
    expect(doc).not.toHaveProperty('byteLength')
  })
})

describe('useMobileSessionDocumentReaders markdown revalidation', () => {
  it.each([
    {
      reply: { editable: false, readOnlyReason: 'host_read_only' },
      expected: { editable: false, readOnlyReason: 'host_read_only' }
    },
    { reply: { isDirty: true }, expected: { stale: true } },
    {
      reply: { truncated: true, byteLength: 3_000_000 },
      expected: { truncated: true, byteLength: 3_000_000 }
    }
  ])(
    'applies metadata changes with unchanged content and version: $expected',
    async ({ reply, expected }) => {
      const harness = mountMarkdownReads(readyMarkdown('# head'), () =>
        readTabResult({
          content: '# head',
          version: 'v1',
          editable: true,
          readOnlyReason: undefined,
          ...reply
        })
      )
      await harness.read()
      expect(harness.doc).toMatchObject(expected)
    }
  )

  it('does not overwrite a phone save that finishes during a background read', async () => {
    const pending = deferredPromise<RpcResponse>()
    const harness = mountMarkdownReads(readyMarkdown('# head'), () => pending.promise)
    const reading = harness.read()
    const saved = readyMarkdown('saved phone draft', { baseVersion: 'v3' })
    harness.docs.set('tab-md', saved)
    pending.resolve(readTabResult({ content: '# older server text', version: 'v2' }))
    await reading
    expect(harness.doc).toBe(saved)
  })

  it.each([
    [
      'keeps a clean document mounted when the reread is unchanged',
      readTabResult({ content: '# head', version: 'v1', editable: true, readOnlyReason: undefined })
    ],
    ['keeps the visible document when a reread fails', TAB_GONE],
    ['keeps the visible document when disk fallback fails too', RENDERER_DOWN]
  ])('%s', async (_name, reply) => {
    const initial = readyMarkdown('# head')
    const harness = mountMarkdownReads(initial, () => reply)
    await harness.read()
    expect(harness.published).toEqual([])
    expect(harness.doc).toBe(initial)
  })

  it('updates a clean document in place when desktop content changed', async () => {
    const harness = mountMarkdownReads(readyMarkdown('# head'), () =>
      readTabResult({ content: '# next', version: 'v2' })
    )
    await harness.read()
    expect(harness.published.map((doc) => doc.status)).toEqual(['ready'])
    expect(harness.doc).toMatchObject({
      status: 'ready',
      content: '# next',
      localContent: '# next',
      baseVersion: 'v2',
      isDirty: false
    })
  })

  it('drops a reread that loses to an edit made while it was in flight', async () => {
    const pending = deferredPromise<RpcResponse>()
    const harness = mountMarkdownReads(readyMarkdown('# head'), () => pending.promise)
    const reading = harness.read()
    const current = harness.doc
    if (current?.status !== 'ready') {
      throw new Error('Expected the clean document to stay visible')
    }
    harness.docs.set('tab-md', { ...current, localContent: 'phone draft', isDirty: true })
    pending.resolve(readTabResult({ content: '# server', version: 'v2' }))
    await reading
    expect(harness.doc).toMatchObject({
      status: 'ready',
      content: '# head',
      localContent: 'phone draft',
      isDirty: true
    })
    expect(harness.published.every((doc) => doc.status !== 'loading')).toBe(true)
  })

  it('reloads a dirty document instead of keeping the draft', async () => {
    const initial = readyMarkdown('# head', { localContent: 'phone draft', isDirty: true })
    const harness = mountMarkdownReads(initial, () =>
      readTabResult({ content: '# server', version: 'v2' })
    )
    await harness.read()
    expect(harness.published.map((doc) => doc.status)).toEqual(['loading', 'ready'])
    expect(harness.doc).toMatchObject({
      status: 'ready',
      content: '# server',
      localContent: '# server',
      isDirty: false
    })
  })

  it('keeps the newer reread when an older one finishes later', async () => {
    const older = deferredPromise<RpcResponse>()
    let calls = 0
    const harness = mountMarkdownReads(readyMarkdown('# head'), () => {
      calls += 1
      return calls === 1 ? older.promise : readTabResult({ content: '# new', version: 'v2' })
    })
    const first = harness.read()
    const second = harness.read()
    await second
    const current = harness.doc
    older.resolve(readTabResult({ content: '# old', version: 'v0' }))
    await first
    expect(harness.doc).toBe(current)
    expect(current).toMatchObject({ content: '# new', baseVersion: 'v2' })
    expect(harness.published.every((doc) => doc.status !== 'loading')).toBe(true)
  })

  it('updates from disk without unmounting when the desktop renderer is down', async () => {
    const harness = mountMarkdownReads(readyMarkdown('# head'), (method) =>
      method === 'files.read' ? rpcOk({ content: '# disk' }) : RENDERER_DOWN
    )
    await harness.read()
    expect(harness.published.map((doc) => doc.status)).toEqual(['ready'])
    expect(harness.doc).toMatchObject({ status: 'ready', content: '# disk', editable: false })
  })

  it('does not restore a document closed while a reread was in flight', async () => {
    const pending = deferredPromise<RpcResponse>()
    const harness = mountMarkdownReads(readyMarkdown('# head'), () => pending.promise)
    const reading = harness.read()
    harness.docs.delete('tab-md')
    pending.resolve(readTabResult({ content: '# late', version: 'v2' }))
    await reading
    expect(harness.docs.has('tab-md')).toBe(false)
  })
})
