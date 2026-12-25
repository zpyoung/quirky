import type {
  ResourceAddress,
  ResourceLocator,
  ResourceView
} from '@quirky/plugin-sdk/live-resources'
import { ResourceFollower, type ResourceFollowState } from '@quirky/plugin-sdk/resource-follower'
import { LIVE_SCHEMAS } from '../live-binding'
import { followPort, readResource, type Reading } from './live-asking'

/** What a pin shows now, and how current that is. */
export type Shown<V> = {
  phase: ResourceFollowState['phase'] | Reading<V>['phase']
  reason: string | null
  view: V | null
  checkedAt: number | null
  /** The live resources behind it, which know their own revisions. */
  followed: ResourceView[]
}
/** `start` it when it is seen, `pause` it when it isn't and `close` it for good. */
export type LivePin<V> = {
  start(isOn: boolean): void
  refresh(isOn: boolean): void
  pause(): void
  close(): void
  shown(): Shown<V>
}

const LOADING = { phase: 'loading', reason: null, view: null } as const

/** Follows one run while it can, and reads it one time where nothing can be followed. */
export function createLiveRun({
  projectKey,
  resource,
  changed
}: {
  projectKey: string
  resource: ResourceLocator | ResourceAddress
  changed: () => void
}): LivePin<ResourceView> {
  let follower: ResourceFollower | null = null
  /** What the follower said last. */
  let live: ResourceFollowState | null = null
  /** The last single read, until it may no longer be shown. */
  let once: Reading<ResourceView> | null = null
  let reading: symbol | null = null
  let expiry: ReturnType<typeof setTimeout> | undefined
  let isRunning = false

  function forgetRead() {
    reading = null
    once = null
    clearTimeout(expiry)
  }

  async function read() {
    forgetRead()
    const turn = Symbol('read')
    reading = turn
    changed()
    const answer = await readResource(projectKey, resource)
    if (turn !== reading) {
      return
    }
    reading = null
    once = answer
    if (answer.phase === 'once') {
      expiry = setTimeout(() => {
        once = { phase: 'expired', reason: null, view: null }
        changed()
      }, answer.shownFor)
    }
    changed()
  }

  function accept(state: ResourceFollowState) {
    live = state
    // The host just refused to go on, which can also mean that an earlier read may not be shown.
    const isRefused = state.phase === 'fallback'
    if (state.view || state.phase === 'unavailable') {
      forgetRead()
    } else if (isRunning && !reading && (isRefused || (state.phase !== 'loading' && !once))) {
      void read()
      return
    }
    changed()
  }

  function start(isOn: boolean) {
    isRunning = true
    if (once?.phase !== 'once') {
      forgetRead()
    }
    if (!isOn) {
      follower?.close()
      follower = null
      live = null
      if (once) {
        changed()
      } else {
        void read()
      }
      return
    }
    follower ??= new ResourceFollower(
      { projectKey, resource, schemas: LIVE_SCHEMAS },
      followPort,
      accept
    )
    follower.start()
  }

  return {
    start,
    refresh(isOn) {
      forgetRead()
      start(isOn)
    },
    pause() {
      isRunning = false
      reading = null
      follower?.pause()
    },
    close() {
      isRunning = false
      follower?.close()
      live = null
      forgetRead()
    },
    shown() {
      const isAnswered = reading || once?.phase === 'once' || once?.phase === 'unavailable'
      const isTrying = live?.phase === 'reconnecting' && !isAnswered
      const state =
        live && (live.view || live.phase === 'unavailable' || isTrying) ? live : (once ?? LOADING)
      return {
        ...state,
        checkedAt: 'checkedAt' in state ? state.checkedAt : null,
        followed: state.view ? [state.view] : []
      }
    }
  }
}
