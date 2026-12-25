import type { ResourceLocator } from '@quirky/plugin-sdk/live-resources'
import { ResourceFollower, type ResourceFollowState } from '@quirky/plugin-sdk/resource-follower'
import type { ResourceViewReading } from '@quirky/plugin-sdk/resource-views'
import { isReadable, LIVE_SCHEMAS } from '../live-binding'
import { followPort, openView, type Reading } from './live-asking'
import type { LivePin, Shown } from './live-run'

const RETRY_MS = 10_000
/** Several sources can change at once, and one read shows them all. */
const SETTLE_MS = 500

const hasEnded = ({ phase }: ResourceFollowState) => phase === 'fallback' || phase === 'unavailable'
/** Differs once the source has something else to show, or lets this plugin see something else. */
const signOf = ({ view, phase, reason }: ResourceFollowState) =>
  JSON.stringify(view ? [view.cursor, view.coverage, view.health] : [phase, reason])

type FollowedSource = {
  follower: ResourceFollower
  state: ResourceFollowState | null
  sign: string | null
}

/**
 * One reviewed view. The host decides what of it may be shown, so this always opens the view again
 * and follows its sources only to learn when.
 */
export function createLiveView({
  projectKey,
  id,
  changed
}: {
  projectKey: string
  /** Of the saved resource. The panel never names a view itself. */
  id: string
  changed: () => void
}): LivePin<ResourceViewReading> {
  let answer: Reading<ResourceViewReading> | null = null
  let reading: symbol | null = null
  /** A change that came while the view was being read. */
  let isDue = false
  /** The last read failed, so what is shown may be behind its sources. */
  let isBehind = false
  let isRunning = false
  let isOn = true
  let expiry: ReturnType<typeof setTimeout> | undefined
  let next: ReturnType<typeof setTimeout> | undefined
  const sources = new Map<string, FollowedSource>()

  function leave(name: string) {
    sources.get(name)?.follower.close()
    sources.delete(name)
  }

  function readSoon(delay: number) {
    clearTimeout(next)
    next = setTimeout(() => void read(), delay)
  }

  function follow(name: string, resource: ResourceLocator) {
    const accept = (state: ResourceFollowState) => {
      source.state = state
      if (state.view || hasEnded(state)) {
        const sign = signOf(state)
        if (sign !== source.sign) {
          source.sign = sign
          readSoon(SETTLE_MS)
        }
      }
      changed()
    }
    const followed = { projectKey, resource, schemas: LIVE_SCHEMAS }
    const source: FollowedSource = {
      follower: new ResourceFollower(followed, followPort, accept),
      state: null,
      sign: null
    }
    sources.set(name, source)
    source.follower.start()
  }

  function followSources() {
    const wanted = new Map<string, ResourceLocator>()
    for (const source of isOn ? (answer?.view?.sources ?? []) : []) {
      const { provider, type, key, schema, reason } = source
      const isGiven = reason === null || reason === 'provider_failed'
      if (isGiven && isReadable(source) && LIVE_SCHEMAS.includes(schema)) {
        wanted.set(JSON.stringify([provider, type, key]), { provider, type, key })
      }
    }
    for (const name of sources.keys()) {
      if (!wanted.has(name)) {
        leave(name)
      }
    }
    for (const [name, resource] of wanted) {
      if (!sources.has(name)) {
        follow(name, resource)
      }
    }
  }

  async function read() {
    clearTimeout(next)
    if (reading) {
      isDue = true
      return
    }
    const turn = Symbol('read')
    reading = turn
    changed()
    const latest = await openView(projectKey, id)
    if (turn !== reading) {
      return
    }
    reading = null
    const isBroken = latest.phase === 'failed'
    isBehind = isBroken && isOn && Boolean(answer?.view)
    if (!isBehind) {
      clearTimeout(expiry)
      answer = latest
      if (latest.phase === 'once') {
        expiry = setTimeout(expire, latest.shownFor)
      }
      followSources()
    }
    if (isDue) {
      isDue = false
      readSoon(SETTLE_MS)
    } else if (isBroken && isOn) {
      readSoon(RETRY_MS)
    }
    changed()
  }

  /** Its grants were checked too long ago, so it is dropped before it is read again. */
  function expire() {
    answer = { phase: 'expired', reason: null, view: null }
    if (isRunning && isOn) {
      void read()
    } else {
      changed()
    }
  }

  function pause() {
    isRunning = false
    reading = null
    isDue = false
    clearTimeout(next)
    sources.forEach(({ follower }) => follower.pause())
  }

  function start(on: boolean) {
    isRunning = true
    isOn = on
    if (!on) {
      for (const name of sources.keys()) {
        leave(name)
      }
    }
    // After a new session, the answer to the running read may never come.
    reading = null
    sources.forEach(({ follower }) => follower.start())
    if (on || !answer?.view) {
      void read()
    } else {
      changed()
    }
  }

  function phase(): Shown<ResourceViewReading>['phase'] {
    if (!answer?.view) {
      return reading || !answer ? 'loading' : answer.phase
    }
    const states = [...sources.values()].map(({ state }) => state)
    if (isBehind || states.some((state) => state?.phase === 'reconnecting')) {
      return 'reconnecting'
    }
    if (states.length === 0 || states.some((state) => state && hasEnded(state))) {
      return 'once'
    }
    if (states.some((state) => !state || state.phase === 'loading')) {
      return 'loading'
    }
    return states.some((state) => state?.phase === 'stale') ? 'stale' : 'live'
  }

  return {
    start,
    pause,
    refresh(on) {
      pause()
      if (!on) {
        answer = null
      }
      start(on)
    },
    close() {
      pause()
      clearTimeout(expiry)
      for (const name of sources.keys()) {
        leave(name)
      }
      answer = null
    },
    shown: () => ({
      phase: phase(),
      reason: answer?.reason ?? null,
      view: answer?.view ?? null,
      checkedAt: answer?.phase === 'once' ? answer.checkedAt : null,
      followed: [...sources.values()].flatMap(({ state }) => state?.view ?? [])
    })
  }
}
