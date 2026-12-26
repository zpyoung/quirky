import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { freshStartCaller } from '../../../../src/shared/fresh-start-caller'
import { FreshStartFlow, type FreshStartStep } from '../../../../src/shared/fresh-start-flow'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc-client'
import type { MobileSessionTab } from '../mobile-session-route-types'
import { callAgentSession } from '../mobile-structured-agent-session-rpc'
import { structuredSessionOperationId } from '../structured-session-operation-id'

// The host stops the old agent before it makes the new chat.
const FRESH_START_TIMEOUT_MS = 60_000

export type MobileFreshStartArgs = {
  client: RpcClient
  sessionId: string
  connected: boolean
  getGeneration: () => number
  fetchTabs: () => Promise<void>
  getTabs: () => readonly MobileSessionTab[]
  switchTab: (tab: MobileSessionTab) => void
  reportError: (message: string) => void
}

/** Starts the open chat fresh on the paired computer, then moves to the new chat's tab unless the
 *  person went elsewhere meanwhile. */
export function useMobileFreshStart(args: MobileFreshStartArgs): {
  step: FreshStartStep
  flow: FreshStartFlow
} {
  const t = useMobileTranslation()
  const { client, sessionId } = args
  const latest = useRef({ ...args, t })
  useLayoutEffect(() => {
    latest.current = { ...args, t }
  })
  const flow = useMemo(() => {
    const caller = freshStartCaller(
      {
        call: (method, params) =>
          callAgentSession<unknown>(client, method, params, FRESH_START_TIMEOUT_MS, {
            failWhenDisconnected: true
          }),
        newOperationId: () => structuredSessionOperationId()
      },
      sessionId
    )
    let pressedIn: number | null = null
    return new FreshStartFlow(
      () => {
        pressedIn = latest.current.getGeneration()
        return latest.current.connected ? caller : null
      },
      (chat) => {
        const { fetchTabs, getTabs, switchTab, getGeneration, reportError } = latest.current
        const land = () => {
          if (getGeneration() !== pressedIn) {
            return
          }
          const tab = getTabs().find(
            (entry) => entry.type === 'agent-session' && entry.sessionId === chat.sessionId
          )
          if (tab) {
            switchTab(tab)
          } else {
            reportError(
              latest.current.t(
                'session.freshStart.openFromTabs',
                'Started fresh. Open the new chat from the tab list when it appears.'
              )
            )
          }
        }
        void fetchTabs().then(land, land)
      }
    )
  }, [client, sessionId])
  return { flow, step: useSyncExternalStore(flow.subscribe, flow.getStep, flow.getStep) }
}
