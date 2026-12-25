export const LIVE_RESOURCE_CONTRACT: 1
export const RESOURCE_ADDRESS_VERSION: 1
export const LIVE_RESOURCE_LIMITS: Readonly<{
  /** Records in one frame, and in one held view. */
  records: 1000
  /** UTF-8 bytes of what a provider returns for one read. */
  bytes: 524288
}>

/** Names one resource while a worker runs. A saved reference needs a `ResourceAddress`. */
export type ResourceLocator = {
  /** The providing plugin's `publisher.id` key. */
  provider: string
  type: string
  /** The provider's opaque ID. Never a title, label or path. */
  key: string
}

/** Safe to store: it names one resource and gives no access. */
export type ResourceAddress = ResourceLocator & {
  version: 1
  /** `local` names the host that answered. */
  hostId: string
  projectKey: string
  /** The provider raises this when its keys stop meaning the same things. */
  keyspace: number
  /** The schema version the reader last used. It isn't part of the identity. */
  schema: number
}

/** A position in the changes to one resource. It proves nothing about access. */
export type ResourceCursor = {
  schema: number
  /** Changes whenever the provider can't vouch for continuity. */
  epoch: string
  /** Only goes up within an epoch, and may skip. It isn't the domain object's own revision. */
  revision: number
}

export type ResourceRecord = { id: string; value: Readonly<Record<string, unknown>> }

export type ResourceCondition = {
  freshness: {
    /** When the provider last read its source, in epoch milliseconds. */
    observedAt: number
    /** When to stop calling this current. Null when the provider can't say. */
    staleAt: number | null
  }
  /** `missing` holds declared field paths of this schema version only. */
  coverage: { state: 'complete' | 'partial'; missing: string[] }
  health: { state: 'healthy' | 'degraded' | 'unreachable'; reason: string | null }
}

export type ResourceResetReason =
  | 'epoch_changed'
  | 'cursor_ahead'
  | 'cursor_compacted'
  | 'schema_changed'

type SnapshotBody = ResourceCondition & {
  kind: 'snapshot'
  /** Why the reader's own cursor could not continue. Null when it sent none. */
  reset: ResourceResetReason | null
  cursor: ResourceCursor
  records: ResourceRecord[]
}
/** Holds whole changed records. With nothing changed it only refreshes the condition. */
type ChangeBody = ResourceCondition & {
  kind: 'change'
  /** The revision this builds on. */
  base: number
  cursor: ResourceCursor
  changed: ResourceRecord[]
  removed: string[]
}

type FrameEnvelope = {
  contract: 1
  address: ResourceAddress
}
type ReadableFrame = FrameEnvelope & {
  /** The host's grant for this read ends here. Reopen to keep showing it. */
  expiresAt: number
}
export type ResourceSnapshot = ReadableFrame & SnapshotBody
export type ResourceChange = ReadableFrame & ChangeBody
export type ResourceCloseReason =
  | 'released'
  | 'expired'
  | 'revoked'
  | 'missing'
  | 'replaced'
  | 'unsupported_version'
/** Ends a view. Everything received before it must be dropped. */
export type ResourceClosed = FrameEnvelope & { kind: 'closed'; reason: ResourceCloseReason }
export type ResourceFrame = ResourceSnapshot | ResourceChange | ResourceClosed

/** What the host passes to a provider's handler. The project is in `ctx.invocation`. */
export type ResourceProviderRequest = {
  type: string
  key: string
  schema: number
  since: ResourceCursor | null
}
/** What a provider's handler returns. The host adds the address, contract and expiry. */
export type ResourceProviderFrame = SnapshotBody | ChangeBody | { kind: 'missing' }

export type ResourceSourceView =
  | {
      /** `stale` when the source can't vouch for its data any more. */
      state: 'current' | 'stale'
      schema: number
      revision: number
      freshness: ResourceCondition['freshness']
      coverage: ResourceCondition['coverage']
      records: ResourceRecord[]
    }
  /** The reader or this plugin may not read it. That says nothing about whether it exists. */
  | { state: 'withheld' }
  /** Its provider has no such resource. */
  | { state: 'missing' }
  /** It could not be read this time. */
  | { state: 'unavailable' }
/** What the host passes to the handler of a derived resource. */
export type ResourceDerivationRequest = {
  type: string
  key: string
  schema: number
  /** One view for each declared source, all taken at the same moment. */
  sources: Record<string, ResourceSourceView>
}
/**
 * What that handler returns: every record, built from the request alone. The host adds the cursor
 * and condition, and never calls it complete unless every source is.
 */
export type ResourceDerivation = {
  records: ResourceRecord[]
  /** Declared field paths that have no value, besides those of a source that wasn't read. */
  missing: string[]
}

/** One resource that a derived resource reads. Both have the same key, in the same project. */
export type LiveResourceSource = {
  /** Names it in the derivation request. */
  id: string
  /** This plugin, or another one that `liveResourceReads` names. Never a derived type. */
  pluginKey: string
  type: string
  schemas: number[]
  /** Derived paths that take data from this source. A path also covers every path inside it. */
  fields: string[]
}

/** One entry of `contributes.liveResources`. */
export type LiveResourceDeclaration = {
  type: string
  keyspace: number
  handler: string
  /** Every schema version the handler answers, with the only field paths each may carry. */
  versions: {
    schema: number
    fields: string[]
    /** Lets the owner's paired phones and desktops read this version. Leave it out to keep it here. */
    paired?: true
  }[]
  consumers: string[]
  /**
   * Lists this type in the agent catalogs of its consumers that use `resourceCatalog@1`. Agents see
   * the text even if a source or a field is withheld from them, so name nothing private in it.
   */
  catalog?: {
    /** One line of up to 200 characters. */
    description: string
    key: {
      /** What the key is and where an agent finds one. */
      description: string
      /** The only keys there are, for a type with a fixed set. */
      only?: string[]
    }
  }
  /**
   * Makes this a derived resource. The host reads the sources that the reader may read itself, and
   * the handler gets a `ResourceDerivationRequest` instead of a `ResourceProviderRequest`.
   */
  sources?: LiveResourceSource[]
}
/** One entry of `contributes.liveResourceReads`. */
export type LiveResourceRead = { pluginKey: string; type: string; schemas: number[] }

export type ResourceOpenRequest = {
  projectKey: string
  /** A locator, or a saved address to reopen under today's grants. */
  resource: ResourceLocator | ResourceAddress
  /** Continues from a held view. The answer is a change, or a snapshot that says why not. */
  since?: ResourceCursor
}
export type ResourceUnavailableReason =
  | 'not_enabled'
  | 'not_provided'
  | 'wrong_host'
  | 'unsupported_client'
  | 'unsupported_version'
  | 'replaced'
  | 'missing'
  | 'provider_failed'
export type ResourceOpenResult =
  | { status: 'open'; frame: ResourceSnapshot | ResourceChange }
  | { status: 'unavailable'; reason: ResourceUnavailableReason }
export type ResourceSubscribeResult =
  | { status: 'subscribed'; subscription: string }
  | { status: 'unavailable'; reason: ResourceUnavailableReason | 'too_many_subscriptions' }
/** Names a subscription this worker opened for the same project and caller. */
export type HeldResourceSubscription = { projectKey: string; subscription: string }
export type ResourceNextResult =
  /** One frame with everything since the last one. A `closed` frame also ends the subscription. */
  | { status: 'frame'; frame: ResourceFrame }
  /** Nothing changed in time. Keep the held view and call again. */
  | { status: 'waiting' }
  /** Released, or not asked for within a minute. Subscribe again with the held cursor. */
  | { status: 'ended' }
export type LiveResourcesContext = {
  /** Reads once. */
  open(input: ResourceOpenRequest): Promise<ResourceOpenResult>
  /** Follows a resource. Every frame, the first one included, comes from `next`. */
  subscribe(input: ResourceOpenRequest): Promise<ResourceSubscribeResult>
  /** Waits for a frame, for up to 25 seconds. Twenty by default. */
  next(input: HeldResourceSubscription & { waitMs?: number }): Promise<ResourceNextResult>
  /** Safe to repeat. */
  release(input: HeldResourceSubscription): Promise<null>
  /**
   * For providers, after committing a change to one resource. It only asks the host to read again,
   * so call it even when nobody may be watching.
   */
  changed(input: { projectKey: string; type: string; key: string }): Promise<null>
}

/** Returns a clean copy, so callers never store fields the address doesn't have. */
export function readResourceAddress(
  value: unknown
):
  | { ok: true; address: ResourceAddress }
  | { ok: false; reason: 'malformed' | 'unsupported_version' }

/** Equal for two addresses only when they name the same resource. Schema versions don't count. */
export function resourceIdentity(address: ResourceAddress): string

export type ResourceReader = { contracts: number[]; schemas: number[] }
/** The one set of version rules. The host and every reader of a saved address use it. */
export function resolveResourceVersion(
  saved: Pick<ResourceAddress, 'keyspace' | 'schema'> | null,
  offered: Pick<LiveResourceDeclaration, 'keyspace' | 'versions'>,
  reader: ResourceReader
):
  | { ok: true; schema: number; fields: string[] }
  | { ok: false; reason: 'unsupported_client' | 'unsupported_version' | 'replaced' }

/** Throws `invalid_resource_request` for anything the host would not have sent. */
export function readResourceRequest(value: unknown): ResourceProviderRequest

/** Throws `invalid_resource_request` too. */
export function readDerivationRequest(value: unknown): ResourceDerivationRequest

/** Whether a provider can answer `cursor` with a change, or needs a snapshot with this reset. */
export function resolveResourceResume(
  range: {
    epoch: string
    revision: number
    /** Lowest revision whose change is still kept. */
    oldestRevision: number
  },
  cursor: Pick<ResourceCursor, 'epoch' | 'revision'>
):
  | { ok: true; afterRevision: number }
  | { ok: false; reset: Exclude<ResourceResetReason, 'schema_changed'> }

export type ProviderFrameProblem =
  | 'malformed'
  | 'undeclared_field'
  | 'wrong_schema'
  | 'wrong_base'
  | 'too_large'
export function readProviderFrame(
  value: unknown,
  request: { schema: number; fields: readonly string[]; since: ResourceCursor | null }
): { ok: true; frame: ResourceProviderFrame } | { ok: false; reason: ProviderFrameProblem }

export function readDerivation(
  value: unknown,
  request: { fields: readonly string[] }
):
  | { ok: true; derivation: ResourceDerivation }
  | { ok: false; reason: 'malformed' | 'undeclared_field' | 'too_large' }

/** One consistent view, built only from frames that were accepted. */
export type ResourceView = ResourceCondition & {
  address: ResourceAddress
  cursor: ResourceCursor
  records: ReadonlyMap<string, ResourceRecord['value']>
  expiresAt: number
}
export type ResourceFrameRefusal =
  | 'malformed'
  | 'unsupported_client'
  | 'unsupported_version'
  | 'wrong_resource'
  | 'replaced'
  | 'schema_changed'
  | 'epoch_changed'
  | 'regressed'
  | 'gap'
  | 'too_large'
export type ResourceFrameResult =
  | { status: 'updated'; view: ResourceView }
  /** Drop the held view. */
  | { status: 'closed'; reason: ResourceCloseReason }
  /** The held view is unchanged. Open again to catch up. */
  | { status: 'refused'; reason: ResourceFrameRefusal }

/** Frames are validated here, so wire data can be passed as received. */
export function applyResourceFrame(
  held: ResourceView | null,
  frame: unknown,
  expected: {
    resource: ResourceLocator & Pick<ResourceAddress, 'projectKey'>
    schemas: readonly number[]
  }
): ResourceFrameResult

export function resourceViewState(view: ResourceView, now: number): 'current' | 'stale' | 'expired'
