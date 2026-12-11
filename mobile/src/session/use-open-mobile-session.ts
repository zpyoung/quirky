import { useCallback } from 'react'
import { useOpenHostStackRoute } from '../navigation/use-open-host-stack-route'
import { mobileSessionRouteTarget, type MobileSessionRouteParams } from './mobile-session-route'
import { randomV4Uuid } from '../platform/random-v4-uuid'

export function useOpenMobileSession(): (params: MobileSessionRouteParams) => void {
  const openHostStackRoute = useOpenHostStackRoute()

  return useCallback(
    (params) => {
      openHostStackRoute(
        params.hostId,
        mobileSessionRouteTarget(
          params.paneKey ? params : { ...params, mobileReopenId: randomV4Uuid() }
        )
      )
    },
    [openHostStackRoute]
  )
}
