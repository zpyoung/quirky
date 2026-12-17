import { useEffect } from 'react'
import { startChatReleaseController, type ChatReleasePresentation } from './chat-release-controller'
import {
  isLocalChatViewOverridden,
  readChatReleaseApi,
  setLocalChatViewOverride,
  subscribeLocalChatViewOverride
} from './chat-view-registry'

const LOCAL_CHAT_EVENT = 'quirky:local-chat'
const TRIAL_BLOCKER = 'Wait for the signed Chat release trial to finish before overriding Chat.'

const localPresentation = new Map<'current', ChatReleasePresentation>()

function localChatCommitted(): boolean {
  if (!('__quirkyLocalModules' in globalThis)) {
    return false
  }
  const runtime: unknown = globalThis.__quirkyLocalModules
  return (
    typeof runtime === 'object' &&
    runtime !== null &&
    'chatOverride' in runtime &&
    runtime.chatOverride === true
  )
}

/** The companion index calls this before React mounts. Stock and paired clients never install it. */
export function installLocalChatGate(changed: () => void): {
  check(): Promise<void>
  dispose(): void
} {
  const api = readChatReleaseApi()
  let trialStarting = false
  let trialOpen = false
  let statusEpoch = 0
  let closed = false
  const blocksTakeover = (): boolean => trialStarting || trialOpen
  const applyCommittedView = (): void => {
    // The event only notifies; the installed runtime publishes the committed presentation.
    setLocalChatViewOverride(api !== null && !blocksTakeover() && localChatCommitted())
  }
  function trialChanged(wasBlocked: boolean, notify: boolean): void {
    if (closed) {
      return
    }
    const blocked = blocksTakeover()
    if (blocked) {
      // A manually requested rollback can open a trial from main. Its signed view must
      // become visible immediately, not after the overlay has been reconciled.
      setLocalChatViewOverride(false)
    }
    if (notify && blocked !== wasBlocked) {
      changed()
    }
  }

  localPresentation.set('current', {
    isOverridden: isLocalChatViewOverridden,
    subscribe: subscribeLocalChatViewOverride,
    trialStarting: (starting) => {
      const wasBlocked = blocksTakeover()
      trialStarting = starting
      trialChanged(wasBlocked, true)
    }
  })
  const offStatus = api?.onChanged((status) => {
    statusEpoch += 1
    const wasBlocked = blocksTakeover()
    trialOpen = status.trial !== null
    trialChanged(wasBlocked, true)
  })
  window.addEventListener(LOCAL_CHAT_EVENT, applyCommittedView)
  applyCommittedView()

  return {
    async check() {
      if (!api) {
        throw new Error('The signed Chat release bridge is unavailable in this window.')
      }
      if (blocksTakeover()) {
        throw new Error(TRIAL_BLOCKER)
      }
      const epoch = statusEpoch
      const status = await api.getStatus()
      if (epoch === statusEpoch) {
        trialOpen = status.trial !== null
        trialChanged(false, false)
      }
      if (blocksTakeover()) {
        throw new Error(TRIAL_BLOCKER)
      }
    },
    dispose() {
      closed = true
      window.removeEventListener(LOCAL_CHAT_EVENT, applyCommittedView)
      offStatus?.()
      // Scope disposal is page teardown, not a detach. Do not start a signed trial in a closing window.
      localPresentation.delete('current')
    }
  }
}

/** Renders nothing; runs the Chat release sequence for the lifetime of the app window. */
export function ChatReleaseControllerBridge(): null {
  useEffect(() => startChatReleaseController(localPresentation.get('current')), [])
  return null
}
