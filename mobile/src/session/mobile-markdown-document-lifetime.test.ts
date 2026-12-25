import { randomBytes } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { rpcFail, rpcOk } from '../test-support/rpc-test-client'
import { hookMount, performHookAction } from '../test-support/rpc-recording/hook-mount'
import { mountFixture } from '../test-support/rpc-recording/recorder-fixture-shape'
import type { RpcResponse } from '../transport/types'
import type { MarkdownDocState, MobileSessionTab } from './mobile-session-route-types'
import { useMobileSessionDocumentReaders } from './use-mobile-session-document-readers'
import { useMobileSessionCloseActions } from './use-mobile-session-close-actions'

type ReaderScope = Parameters<typeof useMobileSessionDocumentReaders>[0]
type CloseScope = Parameters<typeof useMobileSessionCloseActions>[0]

const success = (content: string): RpcResponse =>
  rpcOk({ content, version: 'version', isDirty: false, editable: false })

const unmounts: (() => void)[] = []
afterEach(() => {
  for (const unmount of unmounts.splice(0)) {
    unmount()
  }
})

function mountDocuments(readReply: () => Promise<RpcResponse>) {
  let docs = new Map<string, MarkdownDocState>()
  const tabs: { current: MobileSessionTab[] } = { current: [] }
  const setDocs: ReaderScope['setMarkdownDocs'] = (update) => {
    docs = typeof update === 'function' ? update(docs) : update
  }
  const showToast = vi.fn()
  const closeReply = vi.fn(async (): Promise<RpcResponse> => success(''))
  const client = {
    sendRequest: vi.fn(async (method: string): Promise<RpcResponse> =>
      method === 'markdown.readTab' || method === 'files.read' ? readReply() : closeReply()
    )
  }
  let readers: ReturnType<typeof useMobileSessionDocumentReaders> | undefined
  let close: ReturnType<typeof useMobileSessionCloseActions> | undefined
  const hook = hookMount(() => {
    readers = useMobileSessionDocumentReaders(
      mountFixture<ReaderScope>({
        worktreeId: 'folder-workspace',
        markdownDocsRef: {
          get current() {
            return docs
          }
        },
        client,
        setMarkdownDocs: setDocs,
        setFileDocs: () => {}
      })
    )
    close = useMobileSessionCloseActions(
      mountFixture<CloseScope>({
        worktreeId: 'folder-workspace',
        client,
        showToast,
        sessionTabsRef: tabs,
        setSessionTabs: () => {},
        setFileDocs: () => {},
        setMarkdownDocs: setDocs,
        reconcileBufferedDraftsRef: { current: () => {} },
        closedTabTombstonesRef: { current: new Map() },
        activeSessionTabIdRef: { current: null },
        selectedSessionTabIdRef: { current: null },
        activeSessionTabTypeRef: { current: null },
        activeHandleRef: { current: null },
        setActiveSessionTabId: () => {},
        setActiveHandle: () => {}
      })
    )
  })
  hook.mount()
  unmounts.push(hook.unmount)
  const tab = (id: string) =>
    mountFixture<Extract<MobileSessionTab, { type: 'markdown' }>>({
      type: 'markdown',
      id,
      relativePath: id + '.md',
      isDirty: false
    })
  return {
    get docs() {
      return docs
    },
    closeReply,
    showToast,
    read(id: string) {
      const target = tab(id)
      tabs.current = [target]
      return performHookAction(() => readers?.readMarkdownTab(target))
    },
    close(id: string) {
      return performHookAction(() => close?.handleCloseSessionTab(tab(id)))
    },
    dirty(id: string) {
      const doc = docs.get(id)
      if (doc?.status !== 'ready') {
        throw new Error('Missing ready document')
      }
      docs.set(id, { ...doc, localContent: 'phone draft', isDirty: true })
    }
  }
}

describe('mobile Markdown document lifetime', () => {
  it('releases 40 MiB of clean content after twenty reads and successful closes', async () => {
    const h = mountDocuments(async () => success(randomBytes(1536 * 1024).toString('base64')))
    for (let index = 0; index < 20; index += 1) {
      await h.read('tab-' + index)
      const doc = h.docs.get('tab-' + index)
      expect(doc?.status === 'ready' && Buffer.byteLength(doc.content)).toBe(2 * 1024 * 1024)
      await h.close('tab-' + index)
    }
    expect(h.docs.size).toBe(0)
  })

  it.each(['success', 'failure', 'disk fallback'])(
    'keeps a closed read released after a late %s',
    async (kind) => {
      const delayed = deferredPromise<RpcResponse>()
      const readReply = vi
        .fn()
        .mockReturnValueOnce(delayed.promise)
        .mockResolvedValue(success('disk'))
      const h = mountDocuments(readReply)
      const reading = h.read('closed')
      await h.close('closed')
      const code = kind === 'disk fallback' ? 'renderer_unavailable' : 'tab_not_found'
      delayed.resolve(kind === 'success' ? success('late') : rpcFail('Unavailable', code))
      await reading
      expect(h.docs.size).toBe(0)
      if (kind === 'disk fallback') {
        expect(readReply).toHaveBeenCalledTimes(2)
      }
    }
  )

  it('retains the document when the host refuses close', async () => {
    const h = mountDocuments(async () => success('kept'))
    await h.read('kept')
    const doc = h.docs.get('kept')
    h.closeReply.mockResolvedValue(rpcFail('Refused', 'refused'))
    await h.close('kept')
    expect(h.docs.get('kept')).toBe(doc)
  })

  it('says why the host kept a tab with unsaved edits', async () => {
    const h = mountDocuments(async () => success('kept'))
    h.closeReply.mockResolvedValue(rpcFail('editor_tab_has_unsaved_draft', 'runtime_error'))
    await h.close('kept')
    expect(h.showToast).toHaveBeenCalledWith(
      expect.stringContaining('unsaved changes on your computer'),
      expect.any(Number)
    )
  })

  it('preserves unsaved phone drafts after close', async () => {
    const h = mountDocuments(async () => success('original'))
    await h.read('draft')
    h.dirty('draft')
    const draft = h.docs.get('draft')
    await h.close('draft')
    expect(h.docs.get('draft')).toBe(draft)
  })

  it('keeps a newer read when an older request finishes later', async () => {
    const old = deferredPromise<RpcResponse>()
    const h = mountDocuments(
      vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue(success('new'))
    )
    const first = h.read('same')
    await h.read('same')
    const current = h.docs.get('same')
    old.resolve(success('old'))
    await first
    expect(h.docs.get('same')).toBe(current)
  })
})
