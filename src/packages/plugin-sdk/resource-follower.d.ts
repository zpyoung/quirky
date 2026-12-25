import type {
  HeldResourceSubscription,
  LiveResourcesContext,
  ResourceAddress,
  ResourceCursor,
  ResourceLocator,
  ResourceNextResult,
  ResourceSubscribeResult,
  ResourceView
} from './live-resources.js'

type FollowedTarget = {
  projectKey: string
  /** A locator, or a saved address. */
  resource: ResourceLocator | ResourceAddress
}
export type FollowedResource = FollowedTarget & {
  /** The schema versions that the panel can show. */
  schemas: readonly number[]
}

/** One turn: with `subscription` it waits for the next frame, and without one it subscribes first. */
export type ResourceFollowRequest = FollowedTarget & {
  subscription?: string
  since?: ResourceCursor
}
export type ResourceFollowAnswer =
  /** `at` is the host's own time, which the frame's expiry is measured against. */
  | (ResourceNextResult & { subscription: string; at: number })
  | Extract<ResourceSubscribeResult, { status: 'unavailable' }>

/**
 * The worker's half. The panel holds the view and calls again after each answer, so the worker keeps
 * nothing for it. Two panels get a subscription each, and the host shares their reads. Check what a
 * panel may name before you pass it on.
 */
export function followResource(
  ctx: { liveResources: Pick<LiveResourcesContext, 'subscribe' | 'next' | 'release'> },
  request: ResourceFollowRequest
): Promise<ResourceFollowAnswer>

/** The panel's way to its own worker, usually two calls of `invoke`. */
export type ResourceFollowPort = {
  /** Brings the answer of `followResource`. A refusal must reject. */
  follow(request: ResourceFollowRequest): Promise<unknown>
  unfollow(held: HeldResourceSubscription): Promise<unknown>
}

export type ResourceFollowState = {
  /**
   * `fallback` means that nothing live is available. `unavailable` means that nothing about the
   * resource may be shown any more.
   */
  phase: 'loading' | 'live' | 'stale' | 'reconnecting' | 'fallback' | 'unavailable'
  /** A short code from the host or provider, for a phase that has one. */
  reason: string | null
  /** The last valid revision. Null when there is none, or when it may no longer be shown. */
  view: ResourceView | null
  /** When the host last confirmed what is shown, in this device's time. */
  checkedAt: number | null
}

/**
 * The panel's half. It follows one live resource through the panel's own commands. The host decides
 * on every call whether the view may still be shown.
 */
export class ResourceFollower {
  constructor(
    followed: FollowedResource,
    port: ResourceFollowPort,
    onState: (state: ResourceFollowState) => void
  )
  /** Starts, or starts again at once, from the held revision if there is one. */
  start(): void
  /** Releases the host's subscription. Call it while the panel is hidden. The view stays until its own expiry. */
  pause(): void
  close(): void
}
