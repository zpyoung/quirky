import { useCallback, useEffect, useRef } from 'react'
import { useFocusEffect } from 'expo-router'
import { AppState } from 'react-native'
import { reviewRefreshIntervalMs } from '../../../../src/shared/review-refresh-policy'
import type { PRInfo } from '../../../../src/shared/github/pull-request-types'
import type { PrSidebarLoadOptions } from '../../session/use-mobile-pr-sidebar-controller'

export function MobilePrPolling({
  pr,
  load
}: {
  pr: PRInfo
  load: (options: PrSidebarLoadOptions) => Promise<void>
}) {
  const latest = useRef(load)
  useEffect(() => {
    latest.current = load
  }, [load])
  const cadence = reviewRefreshIntervalMs({
    state: pr.state,
    checksStatus: pr.checksStatus,
    hasReview: true,
    selected: true
  })
  useFocusEffect(
    useCallback(() => {
      if (cadence === null) {
        return
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      let stopped = false
      let inFlight = false
      const schedule = () => {
        clearTimeout(timer)
        if (stopped || inFlight || AppState.currentState !== 'active') {
          return
        }
        timer = setTimeout(() => {
          inFlight = true
          void latest.current({ preserveReadyOnFailure: true }).finally(() => {
            inFlight = false
            schedule()
          })
        }, cadence)
      }
      const subscription = AppState.addEventListener('change', schedule)
      schedule()
      return () => {
        stopped = true
        clearTimeout(timer)
        subscription.remove()
      }
    }, [cadence, pr.url])
  )
  return null
}
