import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/store'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { BROWSER_FIND_IN_PAGE_RUNTIME_CAPABILITY } from '../../../../../shared/browser-runtime-capabilities'
import type { BrowserFindInPageResult } from '../../../../../shared/runtime-browser-contracts'
import type {
  BrowserFindOptions,
  BrowserFindResultEvent,
  BrowserFindTarget
} from '../assemble-chrome/browser-find-target'
import type {
  RemoteBrowserRuntimeTarget,
  RemoteBrowserPaneNotice
} from './remote-browser-page-input-model'

type FindStep = { requestId: number; text: string; options?: BrowserFindOptions } | { stop: true }

function createRemoteFindTarget(
  send: (step: FindStep) => Promise<BrowserFindInPageResult | null>
): BrowserFindTarget {
  const listeners = new Set<(event: BrowserFindResultEvent) => void>()
  const queue: FindStep[] = []
  let requestId = 0
  let searching = false
  let running = false
  const enqueue = (step: FindStep): void => {
    if ('stop' in step || step.options?.findNext === true) {
      queue.length = 0
    }
    queue.push(step)
    if (running) {
      return
    }
    running = true
    void (async () => {
      try {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const result = await send(next)
          if (!('stop' in next) && result && searching && next.requestId === requestId) {
            const event = { result: { ...result, requestId } }
            for (const listener of listeners) {
              listener(event)
            }
          }
        }
      } finally {
        running = false
      }
    })()
  }
  return {
    findInPage(text, options) {
      searching = true
      enqueue({ requestId: ++requestId, text, options })
      return requestId
    },
    stopFindInPage() {
      if (searching) {
        searching = false
        enqueue({ stop: true })
      }
    },
    addEventListener(_type, listener) {
      listeners.add(listener)
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener)
    }
  }
}

export function useRemoteBrowserPageFind({
  runtimeEnvironmentId,
  active,
  url,
  loading,
  runtimeTarget,
  runtimeWorktree,
  remotePageId,
  setPaneNotice
}: {
  runtimeEnvironmentId: string
  active: boolean
  url: string
  loading: boolean
  runtimeTarget: () => RemoteBrowserRuntimeTarget | null
  runtimeWorktree: string
  remotePageId: string | null
  setPaneNotice: (notice: RemoteBrowserPaneNotice | null) => void
}) {
  const supported = useAppStore(
    (state) =>
      state.runtimeStatusByEnvironmentId
        .get(runtimeEnvironmentId)
        ?.status?.capabilities?.includes(BROWSER_FIND_IN_PAGE_RUNTIME_CAPABILITY) ?? false
  )
  const [findOpen, setFindOpen] = useState(false)
  const [seen, setSeen] = useState({ active, url, loading })
  if (seen.active !== active || seen.url !== url || seen.loading !== loading) {
    setSeen({ active, url, loading })
    if (!active || seen.url !== url || loading) {
      setFindOpen(false)
    }
  }

  const findTargetRef = useMemo(() => {
    const target = runtimeTarget()
    const page = remotePageId
    if (!target || !page || !supported) {
      return { current: null }
    }
    let searchingTarget = true
    const current = createRemoteFindTarget(async (step) => {
      if (!searchingTarget && !('stop' in step)) {
        return null
      }
      try {
        const params = { worktree: runtimeWorktree, page }
        const options = { timeoutMs: 8_000, suppressFeatureInteraction: true }
        if ('stop' in step) {
          await callRuntimeRpc(target, 'browser.stopFindInPage', params, options)
          return null
        }
        return await callRuntimeRpc<BrowserFindInPageResult>(
          target,
          'browser.findInPage',
          { ...params, text: step.text, ...step.options },
          options
        )
      } catch (error) {
        if (searchingTarget && !('stop' in step)) {
          setPaneNotice({
            kind: 'consequence',
            text: error instanceof Error ? error.message : 'Find in page failed.'
          })
        }
        return null
      }
    })
    return {
      current,
      setMounted: (mounted: boolean) => {
        searchingTarget = mounted
      }
    }
  }, [remotePageId, runtimeTarget, runtimeWorktree, setPaneNotice, supported])

  useEffect(() => {
    findTargetRef.setMounted?.(true)
    return () => {
      findTargetRef.setMounted?.(false)
      findTargetRef.current?.stopFindInPage('clearSelection')
    }
  }, [findTargetRef])

  const open = useCallback(() => setFindOpen(true), [])
  const close = useCallback(() => setFindOpen(false), [])
  return {
    findTargetRef,
    open: supported && remotePageId ? open : undefined,
    close,
    isOpen: supported && findOpen
  }
}
