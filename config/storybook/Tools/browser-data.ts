import type { BrowserHistoryEntry } from '../../../src/shared/browser-workspace-types'
import type { BrowserPageAnnotation } from '../../../src/shared/browser-grab-types'
import type { RuntimeStatus } from '../../../src/shared/runtime-session-contracts'
import type { BrowserFindTarget } from '@/components/browser-pane/assemble-chrome/browser-find-target'

export const worktreeId = 'storybook-browser-worktree'
export const pageId = 'storybook-browser-page'
export const pageUrl = 'https://atlas.example.test/overview'
export const pageOrigin = 'https://atlas.example.test'
export const historyEntry: BrowserHistoryEntry = {
  url: pageUrl,
  normalizedUrl: pageUrl,
  title: 'Atlas overview',
  lastVisitedAt: 1_800_000_000_000,
  visitCount: 4
}

export const runtimeStatus: RuntimeStatus = {
  runtimeId: 'storybook-runtime',
  rendererGraphEpoch: 1,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  capabilities: []
}

const selection = { x: 32, y: 64, width: 220, height: 32 }
export const pageAnnotation: BrowserPageAnnotation = {
  id: 'atlas-note',
  browserPageId: pageId,
  comment: 'Use a clearer heading here.',
  intent: 'change',
  priority: 'suggestion',
  createdAt: '2026-12-01T12:00:00.000Z',
  payload: {
    page: {
      sanitizedUrl: pageUrl,
      title: 'Atlas overview',
      viewportWidth: 940,
      viewportHeight: 620,
      scrollX: 0,
      scrollY: 0,
      devicePixelRatio: 1,
      capturedAt: '2026-12-01T12:00:00.000Z'
    },
    target: {
      tagName: 'h1',
      selector: '#overview-heading',
      textSnippet: 'Atlas overview',
      htmlSnippet: '<h1 id="overview-heading">Atlas overview</h1>',
      attributes: { id: 'overview-heading' },
      accessibility: {
        role: 'heading',
        accessibleName: 'Atlas overview',
        ariaLabel: null,
        ariaLabelledBy: null
      },
      rectViewport: selection,
      rectPage: selection,
      computedStyles: {
        display: 'block',
        position: 'static',
        width: '220px',
        height: '32px',
        margin: '0',
        padding: '0',
        color: '#191919',
        backgroundColor: 'transparent',
        border: '0',
        borderRadius: '0',
        fontFamily: 'sans-serif',
        fontSize: '24px',
        fontWeight: '600',
        lineHeight: '32px',
        textAlign: 'left',
        zIndex: 'auto'
      }
    },
    nearbyText: [],
    ancestorPath: ['main'],
    screenshot: null
  }
}

export function createFindTarget(): BrowserFindTarget {
  let requestId = 0
  let ordinal = 1
  const listeners = new Set<Parameters<BrowserFindTarget['addEventListener']>[1]>()
  return {
    findInPage(text, options) {
      const id = ++requestId
      const matches = text.toLowerCase() === 'atlas' ? 3 : 0
      ordinal = options?.findNext === false ? ((ordinal + (options.forward ? 0 : 1)) % 3) + 1 : 1
      const activeMatchOrdinal = matches ? ordinal : 0
      queueMicrotask(() => {
        for (const listener of listeners) {
          listener({ result: { requestId: id, activeMatchOrdinal, matches } })
        }
      })
      return id
    },
    stopFindInPage() {
      ordinal = 1
    },
    addEventListener(_type, listener) {
      listeners.add(listener)
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener)
    }
  }
}

const pendingApiRestores = new WeakMap<object, () => void>()

/** Override story-owned methods without replacing the preview's other preload members. */
export function installStoryApi<K extends keyof Window['api']>(
  namespace: K,
  handlers: Partial<Window['api'][K]>
): () => void {
  const api = window.api
  const current = api[namespace]
  // React can set up the next story before the previous teardown microtask runs.
  if (current) {
    pendingApiRestores.get(current)?.()
  }
  const previous = Object.getOwnPropertyDescriptor(api, namespace)
  const installed = { ...api[namespace], ...handlers }
  Object.defineProperty(api, namespace, { configurable: true, enumerable: true, value: installed })
  const restore = () => {
    pendingApiRestores.delete(installed)
    if (api[namespace] !== installed) {
      return
    }
    if (previous) {
      Object.defineProperty(api, namespace, previous)
    } else {
      Reflect.deleteProperty(api, namespace)
    }
  }
  return () => {
    pendingApiRestores.set(installed, restore)
    // Keep the fixture installed while descendant unmount effects run.
    queueMicrotask(restore)
  }
}
