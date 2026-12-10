import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBrowserMockApi, createTestStore } from './browser-slice-test-harness'
import { makeAnnotation } from './browser-annotation-test-fixture'

vi.mock('@/runtime/web-runtime-browser-creation', () => ({
  createWebRuntimeSessionBrowserTab: vi.fn()
}))

function createAnnotatedPage() {
  vi.stubGlobal('window', { api: createBrowserMockApi(vi.fn()) })
  const store = createTestStore()
  store.setState({ repos: [], folderWorkspaces: [] })
  const workspace = store.getState().createBrowserTab('wt-1', 'https://example.com')
  const pageId = workspace.activePageId
  if (!pageId) {
    throw new Error('Expected browser page')
  }
  store.getState().addBrowserPageAnnotation(makeAnnotation(pageId))
  return { store, workspace, pageId }
}

afterEach(() => vi.unstubAllGlobals())

describe('saved browser note lifetime and marker eligibility', () => {
  it('retires same-URL geometry without changing the saved array or object references', () => {
    const { store, pageId } = createAnnotatedPage()
    const saved = store.getState().browserAnnotationsByPageId[pageId]
    const note = saved[0]
    expect(store.getState().browserAnnotationMarkerIdsByPageId[pageId]).toEqual([note.id])

    store.getState().setBrowserPageUrl(pageId, 'https://example.com')
    expect(store.getState().browserAnnotationMarkerIdsByPageId[pageId]).toEqual([note.id])
    store.getState().invalidateBrowserPageAnnotationGeometry(pageId)

    expect(store.getState().browserAnnotationsByPageId[pageId]).toBe(saved)
    expect(store.getState().browserAnnotationsByPageId[pageId][0]).toBe(note)
    expect(store.getState().browserAnnotationMarkerIdsByPageId[pageId]).toBeUndefined()
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)
    store.getState().invalidateBrowserPageAnnotationGeometry(pageId)
    expect(listener).not.toHaveBeenCalled()
    unsubscribe()

    store.getState().addBrowserPageAnnotation(makeAnnotation(pageId, 'fresh'))
    expect(store.getState().browserAnnotationsByPageId[pageId][0]).toBe(note)
    expect(store.getState().browserAnnotationMarkerIdsByPageId[pageId]).toEqual(['fresh'])
  })

  it('prunes marker IDs when notes are deleted or cleared', () => {
    const { store, pageId } = createAnnotatedPage()
    store.getState().addBrowserPageAnnotation(makeAnnotation(pageId, 'second'))
    expect(store.getState().browserAnnotationMarkerIdsByPageId[pageId]).toEqual([
      'annotation-1',
      'second'
    ])

    store.getState().deleteBrowserPageAnnotation(pageId, 'second')
    expect(store.getState().browserAnnotationMarkerIdsByPageId[pageId]).toEqual(['annotation-1'])
    store.getState().clearBrowserPageAnnotations(pageId)
    expect(store.getState().browserAnnotationsByPageId[pageId]).toBeUndefined()
    expect(store.getState().browserAnnotationMarkerIdsByPageId[pageId]).toBeUndefined()
  })

  it('removes an accepted delivery snapshot after navigation while preserving later edits and additions', async () => {
    const { store, pageId } = createAnnotatedPage()
    store.getState().addBrowserPageAnnotation(makeAnnotation(pageId, 'edited'))
    const delivered = store.getState().browserAnnotationsByPageId[pageId]
    let accept!: () => void
    const delivery = new Promise<void>((resolve) => {
      accept = resolve
    }).then(() => {
      store.getState().removeDeliveredBrowserPageAnnotations(pageId, delivered)
    })
    store.getState().setBrowserPageUrl(pageId, 'https://example.com/next')
    store.getState().invalidateBrowserPageAnnotationGeometry(pageId)
    store.getState().updateBrowserPageAnnotation(pageId, 'edited', {
      comment: 'Edited while sending',
      intent: 'fix'
    })
    store.getState().addBrowserPageAnnotation(makeAnnotation(pageId, 'fresh'))
    accept()
    await delivery

    const remaining = store.getState().browserAnnotationsByPageId[pageId]
    expect(remaining.map((note) => note.id)).toEqual(['edited', 'fresh'])
    expect(remaining[0].comment).toBe('Edited while sending')
    expect(store.getState().browserAnnotationMarkerIdsByPageId[pageId]).toEqual(['fresh'])
    store.getState().removeDeliveredBrowserPageAnnotations(pageId, remaining)
    expect(store.getState().browserAnnotationsByPageId[pageId]).toBeUndefined()
    expect(store.getState().browserAnnotationMarkerIdsByPageId[pageId]).toBeUndefined()
  })

  it.each(['page', 'workspace', 'conversion', 'hydration'] as const)(
    'cleans up note and marker authority on %s teardown',
    (mode) => {
      const { store, workspace, pageId } = createAnnotatedPage()
      if (mode === 'page') {
        store.getState().closeBrowserPage(pageId)
      }
      if (mode === 'workspace') {
        store.getState().closeBrowserTab(workspace.id)
      }
      if (mode === 'conversion') {
        store.getState().convertBrowserPage(pageId, {
          kind: 'workspace-doc',
          docLocation: {
            kind: 'workspace-doc',
            worktreeId: 'wt-1',
            filePath: '/workspace/index.html'
          }
        })
      }
      if (mode === 'hydration') {
        store.getState().hydrateBrowserSession({
          activeRepoId: null,
          activeWorktreeId: null,
          activeTabId: null,
          tabsByWorktree: {},
          terminalLayoutsByTabId: {}
        })
      }
      expect(store.getState().browserAnnotationsByPageId[pageId]).toBeUndefined()
      expect(store.getState().browserAnnotationMarkerIdsByPageId[pageId]).toBeUndefined()
    }
  )
})
