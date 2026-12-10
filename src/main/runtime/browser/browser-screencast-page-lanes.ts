import {
  browserScreencastFrameBudgetsEqual,
  mergeBrowserScreencastFrameBudgets
} from '../../browser/browser-screencast-frame-budget'
import type {
  BrowserScreencastFrameBudget,
  BrowserScreencastLaneViewers,
  BrowserScreencastOptions,
  BrowserScreencastSession
} from '../../browser/browser-screencast-stream-types'
import { screencastSubscriberIsGhost } from '../browser-screencast-ghost-subscriber-eviction'
import { deliverScreencastSubscriberFrame } from '../browser-screencast-subscriber-frame-delivery'
import { isRemoteRuntimeBinaryFrameWithinLimit } from '../../../shared/remote-runtime-memory-limits'
import type {
  ActiveBrowserScreencastLane,
  ActiveBrowserScreencastPage,
  ScreencastLaneFrames
} from './browser-screencast-contracts'

const MAX_SCREENCAST_LANES_PER_PAGE = 3

type LanePage = Pick<ActiveBrowserScreencastPage, 'subscribers' | 'lanes'>

export function screencastLaneViewers(
  page: LanePage & Pick<ActiveBrowserScreencastPage, 'session'>,
  frames: ScreencastLaneFrames,
  leave: (subscriptionId: string, session: BrowserScreencastSession) => void
): BrowserScreencastLaneViewers {
  const onFrame: BrowserScreencastOptions['onFrame'] = (bytes) => {
    frames.lastFrame = isRemoteRuntimeBinaryFrameWithinLimit(bytes) ? bytes : null
    let ghosts: string[] | undefined
    for (const subscriptionId of frames.subscriptionIds) {
      const subscriber = page.subscribers.get(subscriptionId)
      if (!subscriber) {
        continue
      }
      deliverScreencastSubscriberFrame(subscriber, bytes)
      if (screencastSubscriberIsGhost(subscriber.delivery)) {
        ;(ghosts ??= []).push(subscriptionId)
      }
    }
    if (ghosts && page.session) {
      for (const subscriptionId of ghosts) {
        leave(subscriptionId, page.session)
      }
    }
    return true
  }
  return {
    onFrame,
    isViewerBacklogged: () => {
      for (const id of frames.subscriptionIds) {
        if (page.subscribers.get(id)?.pendingFrame != null) {
          return true
        }
      }
      return false
    }
  }
}

export function joinScreencastLane(
  page: LanePage & Pick<ActiveBrowserScreencastPage, 'started'>,
  budget: BrowserScreencastFrameBudget,
  resolveViewers: (frames: ScreencastLaneFrames) => BrowserScreencastLaneViewers
): ActiveBrowserScreencastLane {
  const same = page.lanes.find((lane) =>
    browserScreencastFrameBudgetsEqual(lane.appliedBudget, budget)
  )
  if (same) {
    return same
  }
  if (page.lanes.length < MAX_SCREENCAST_LANES_PER_PAGE) {
    const frames: ScreencastLaneFrames = { subscriptionIds: new Set(), lastFrame: null }
    const opened = page.started.then((session) => session.openLane(budget, resolveViewers(frames)))
    void opened.catch(() => {})
    const lane = { opened, frames, appliedBudget: budget }
    page.lanes.push(lane)
    return lane
  }
  const distance = (lane: ActiveBrowserScreencastLane): [number, number] => [
    Math.abs(lane.appliedBudget.minFrameIntervalMs - budget.minFrameIntervalMs),
    Math.abs(
      lane.appliedBudget.maxWidth * lane.appliedBudget.maxHeight -
        budget.maxWidth * budget.maxHeight
    )
  ]
  return page.lanes.reduce((best, lane) => {
    const [pace, area] = distance(lane)
    const [bestPace, bestArea] = distance(best)
    return pace < bestPace || (pace === bestPace && area < bestArea) ? lane : best
  })
}

export async function applyScreencastLaneFrameBudget(
  page: LanePage,
  lane: ActiveBrowserScreencastLane
): Promise<void> {
  const budgets: BrowserScreencastFrameBudget[] = []
  for (const id of lane.frames.subscriptionIds) {
    const subscriber = page.subscribers.get(id)
    if (subscriber) {
      budgets.push(subscriber.budget)
    }
  }
  const budget = mergeBrowserScreencastFrameBudgets(budgets)
  if (budget && !browserScreencastFrameBudgetsEqual(budget, lane.appliedBudget)) {
    lane.appliedBudget = budget
    await (await lane.opened).updateFrameBudget(budget)
  }
}

export function leaveScreencastLane(page: LanePage, lane: ActiveBrowserScreencastLane): void {
  if (lane.frames.subscriptionIds.size > 0) {
    void applyScreencastLaneFrameBudget(page, lane).catch(() => {})
    return
  }
  const index = page.lanes.indexOf(lane)
  if (index !== -1) {
    page.lanes.splice(index, 1)
  }
  lane.frames.lastFrame = null
  void lane.opened.then((opened) => opened.stop()).catch(() => {})
}
