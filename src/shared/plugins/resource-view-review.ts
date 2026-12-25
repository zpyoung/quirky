import type {
  ResourceViewReading,
  ResourceViewUnavailable
} from '../../packages/plugin-sdk/resource-views'

/** What the owner's own apps show and decide. No plugin or agent gets any of it. */
export type ResourceViewEntry = {
  viewId: string
  pluginKey: string
  pluginName: string
  title: string
  /** Null for a view that was never saved. */
  revision: number | null
  savedAt: number | null
  /** An agent's proposal waits for the owner's review. */
  isWaiting: boolean
  /** Newest first, without the current one. */
  earlier: { revision: number; savedAt: number; title: string }[]
}
export type ResourceViewEntries = { projectKey: string; views: ResourceViewEntry[] }

export type ResourceViewReview = {
  /** Fits only this definition with the rights it had when it was opened. */
  token: string
  /** False while anything that the view uses isn't permitted. */
  canSave: boolean
  /** The saved revision that it would replace. */
  revises: number | null
  expiresAt: number
}
export type ResourceViewListAnswer = ResourceViewEntries | ResourceViewUnavailable
export type OpenedResourceView = ResourceViewReading & {
  pluginKey: string
  pluginName: string
  review: ResourceViewReview | null
}
export type ResourceViewOpenAnswer = OpenedResourceView | ResourceViewUnavailable

type Refused<Reason extends string> = { status: 'refused'; reason: Reason | 'storage_unavailable' }
export type ResourceViewDecisionAnswer =
  | { status: 'saved'; revision: number }
  | { status: 'declined' }
  | Refused<'gone' | 'stale_review' | 'not_permitted' | 'too_many_views'>
export type ResourceViewChangeAnswer =
  | { status: 'removed' }
  | { status: 'restored'; revision: number }
  | Refused<'gone' | 'changed'>
