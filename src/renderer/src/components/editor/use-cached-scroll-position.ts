import { useLayoutEffect, type RefObject } from 'react'
import { scrollTopCache, setWithLRU } from '@/lib/scroll-cache'

const SAVE_DELAY_MS = 150
const RESTORE_MAX_FRAMES = 30

/** Remembers the container's scroll position under `scrollCacheKey`, including on unmount. */
export function useSaveScrollPosition(
  containerRef: RefObject<HTMLElement | null>,
  scrollCacheKey: string
): void {
  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) {
      return
    }
    let throttleTimer: ReturnType<typeof setTimeout> | null = null
    const onScroll = (): void => {
      if (throttleTimer !== null) {
        clearTimeout(throttleTimer)
      }
      throttleTimer = setTimeout(() => {
        setWithLRU(scrollTopCache, scrollCacheKey, container.scrollTop)
        throttleTimer = null
      }, SAVE_DELAY_MS)
    }

    container.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      // Why: a mount torn down before its content renders (StrictMode, a quick tab switch) has
      // zero scrollable height; saving its 0 would clobber a valid cached position.
      if (container.scrollHeight > container.clientHeight || container.scrollTop > 0) {
        setWithLRU(scrollTopCache, scrollCacheKey, container.scrollTop)
      }
      if (throttleTimer !== null) {
        clearTimeout(throttleTimer)
      }
      container.removeEventListener('scroll', onScroll)
    }
  }, [containerRef, scrollCacheKey])
}

/**
 * Restores the remembered position, retrying for up to 30 frames (~500ms) while content that
 * renders asynchronously is still too short. Runs again whenever `content` changes.
 */
export function useRestoreScrollPosition(
  containerRef: RefObject<HTMLElement | null>,
  scrollCacheKey: string,
  content: unknown,
  enabled = true
): void {
  useLayoutEffect(() => {
    const container = containerRef.current
    const targetScrollTop = scrollTopCache.get(scrollCacheKey)
    if (!enabled || !container || targetScrollTop === undefined) {
      return
    }

    let frameId = 0
    let attempts = 0
    const tryRestore = (): void => {
      const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight)
      container.scrollTop = Math.min(targetScrollTop, maxScrollTop)
      if (Math.abs(container.scrollTop - targetScrollTop) <= 1 || maxScrollTop >= targetScrollTop) {
        return
      }
      attempts += 1
      if (attempts < RESTORE_MAX_FRAMES) {
        frameId = window.requestAnimationFrame(tryRestore)
      }
    }

    tryRestore()
    return () => window.cancelAnimationFrame(frameId)
  }, [containerRef, scrollCacheKey, content, enabled])
}
