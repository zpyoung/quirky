import { useLayoutEffect, type RefObject } from 'react'
import { scrollTopCache } from '@/lib/scroll-cache'
import { useSaveScrollPosition } from './use-cached-scroll-position'

export function useIpynbScrollRestoration(
  rootRef: RefObject<HTMLDivElement | null>,
  scrollCacheKey: string,
  content: string
): void {
  useSaveScrollPosition(rootRef, scrollCacheKey)

  useLayoutEffect(() => {
    const container = rootRef.current
    const targetScrollTop = scrollTopCache.get(scrollCacheKey)
    if (container && targetScrollTop !== undefined) {
      container.scrollTop = targetScrollTop
    }
  }, [rootRef, scrollCacheKey, content])
}
