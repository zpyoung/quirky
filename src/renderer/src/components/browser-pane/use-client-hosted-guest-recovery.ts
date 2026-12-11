import { useCallback, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react'
import type { BrowserTabPageState } from './describe-page/browser-page-types'

export function useClientHostedGuestRecovery({
  browserPageId,
  environmentId,
  pageHostGeneration,
  isActiveRef,
  onUpdatePageStateRef,
  setAttachmentError
}: {
  browserPageId: string
  environmentId: string
  pageHostGeneration: number | null
  isActiveRef: MutableRefObject<boolean>
  onUpdatePageStateRef: MutableRefObject<(pageId: string, update: BrowserTabPageState) => void>
  setAttachmentError: (error: string | null) => void
}) {
  const [attachAttempt, setAttachAttempt] = useState(0)
  const [wakingGeneration, setWakingGeneration] = useState<number | null>(null)
  const wakeRequest = useRef<AbortController | null>(null)
  const requestRecovery = useCallback((): void => {
    if (!isActiveRef.current || wakeRequest.current) {
      return
    }
    onUpdatePageStateRef.current(browserPageId, { loading: false })
    const wake = window.api.browser.wakeClientGuest
    if (pageHostGeneration === null || !wake) {
      setAttachmentError('browser_client_page_guest_unavailable')
      return
    }
    const request = new AbortController()
    wakeRequest.current = request
    setAttachmentError(null)
    setWakingGeneration(pageHostGeneration)
    const complete = (woke: boolean): void => {
      if (request.signal.aborted) {
        return
      }
      wakeRequest.current = null
      setWakingGeneration(null)
      if (woke) {
        setAttachAttempt((attempt) => attempt + 1)
      } else {
        setAttachmentError('browser_client_page_guest_unavailable')
      }
    }
    void wake({ browserPageId, environmentId, pageHostGeneration }).then(complete, () =>
      complete(false)
    )
  }, [
    browserPageId,
    environmentId,
    isActiveRef,
    onUpdatePageStateRef,
    pageHostGeneration,
    setAttachmentError
  ])
  const retryGuestRecoveryRef = useRef(requestRecovery)
  useLayoutEffect(() => {
    retryGuestRecoveryRef.current = requestRecovery
    return () => {
      wakeRequest.current?.abort()
      wakeRequest.current = null
    }
  }, [requestRecovery])
  return {
    retryGuestRecoveryRef,
    attachAttempt,
    wakingGuest: wakingGeneration !== null && wakingGeneration === pageHostGeneration
  }
}
