import type {
  LiveResourceDeclaration,
  ProviderFrameProblem,
  ResourceAddress,
  ResourceCursor,
  ResourceFrameRefusal,
  ResourceLocator,
  ResourceProviderFrame,
  ResourceReader
} from './live-resources.js'

/** A provider with two schema versions. Version 2 adds `cost` and `reviewer`. */
export const BUILD_RESOURCE_DECLARATION: LiveResourceDeclaration

/** What a consumer keeps for a saved reference, so every store can prove it round-trips. */
export const SAVED_BUILD_ADDRESS: ResourceAddress

/** Reopening `saved` against what a provider offers now. Addresses are untyped: some are unreadable. */
export const RESOURCE_ADDRESS_FIXTURES: {
  name: string
  saved: Record<string, unknown>
  offered: Pick<LiveResourceDeclaration, 'keyspace' | 'versions'>
  reader: ResourceReader
  outcome: { schema: number } | { reason: string }
}[]

export const PROVIDER_SNAPSHOT: Extract<ResourceProviderFrame, { kind: 'snapshot' }>
export const PROVIDER_FRAME_FIXTURES: {
  name: string
  request: { schema: number; fields: string[]; since: ResourceCursor | null }
  value: unknown
  outcome: 'accepted' | ProviderFrameProblem
}[]

/** Frames in the order one reader receives them, with what each does to its view. */
export const RESOURCE_FRAME_FIXTURES: {
  name: string
  expected: { resource: ResourceLocator & { projectKey: string }; schemas: number[] }
  frames: unknown[]
  outcomes: ('updated' | 'closed' | ResourceFrameRefusal)[]
  /** Null when nothing may be shown at the end. */
  view: { revision: number; records: Record<string, unknown> } | null
}[]
