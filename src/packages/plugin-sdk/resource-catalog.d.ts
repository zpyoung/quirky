import type {
  ResourceAddress,
  ResourceCondition,
  ResourceCursor,
  ResourceLocator,
  ResourceRecord,
  ResourceUnavailableReason
} from './live-resources.js'

/** One resource that the current task may use, as the calling plugin's own policy decided. */
export type EligibleResource = {
  resource: ResourceLocator | ResourceAddress
  /** Allows only these field paths. Leave it out to allow every field that the reader may see. */
  fields?: string[]
  /** Allows only this revision. Once the resource changed, a read says `revision_changed`. */
  at?: ResourceCursor
  /** The task policy. `human-only` is never offered; `reference` resources are found by
   *  relevance and read with their revision provenance, never delivered upfront. */
  policy?: 'required' | 'on-demand' | 'reference' | 'evidence' | 'human-only'
}

type CatalogScope = {
  projectKey: string
  /**
   * Leaves only these resources in the catalog. Anything that this plugin may not read stays out,
   * so a list can never add access. An empty list gives an empty catalog. Pass the current list
   * with every call: a handle stops working once its entry is changed or taken off.
   */
  eligible?: EligibleResource[]
}

export type ResourceCatalogRefusal = {
  status: 'unavailable'
  reason:
    | ResourceUnavailableReason
    /** The handle is unknown, or a plugin, grant, session or the task's list changed. */
    | 'stale_handle'
    /** The list changed since that page. Start again without a cursor. */
    | 'stale_cursor'
    | 'invalid_key'
    /** The path doesn't exist or isn't permitted. */
    | 'unknown_field'
    | 'unknown_record'
    | 'revision_changed'
    | 'rate_limited'
  retryAfterMs?: number
}

type CatalogResource = {
  /** Works for this caller only, until something it depends on changes. It grants nothing. */
  handle: string
  provider: string
  type: string
  schema: number
  /** Set when the handle names one resource. Otherwise a read needs a key. */
  key?: string
}
export type ResourceCatalogEntry = CatalogResource & {
  description: string
  freshness: 'current' | 'frozen'
}
export type ResourceCatalogPage = {
  status: 'listed'
  entries: ResourceCatalogEntry[]
  /** Matches that this caller may see. Nothing else is counted anywhere. */
  total: number
  /** Pass it as `cursor` with the same query. Null at the end. */
  next: string | null
}
export type ResourceDescription = ResourceCatalogEntry & {
  status: 'described'
  /** JSON schema for what a read needs besides the handle. */
  parameters: {
    type: 'object'
    properties: {
      key?: { type: 'string'; description: string; enum?: string[]; pattern?: string }
    }
    required: 'key'[]
    additionalProperties: false
  }
  fields: string[]
  /** Permitted fields that didn't fit. */
  moreFields: number
  validForMs: number
  revision: ResourceCursor | null
}
export type ResourceReading = Omit<CatalogResource, 'key'> &
  ResourceCondition & {
    status: 'read'
    key: string
    /** The same position that a panel gets for the same resource and version. */
    revision: ResourceCursor
    /** `stale` when the provider can't vouch for the records any more. */
    state: 'current' | 'stale'
    /** Paths of `coverage.missing` that didn't fit. */
    moreMissing: number
    expiresAt: number
    records: ResourceRecord[]
    /** A record that is too large for this answer. Ask for fewer fields or more bytes. */
    oversized: { id: string; bytes: number } | null
    /** Pass it as `from`. The next answer can have another revision. */
    next: string | null
    remaining: number
  }

/** Needs `resourceCatalog@1`. Every call checks the caller's and both plugins' access again. */
export type ResourceCatalogContext = {
  list(
    input: CatalogScope & { query?: string; cursor?: string; limit?: number; maxBytes?: number }
  ): Promise<ResourceCatalogPage | ResourceCatalogRefusal>
  describe(
    input: CatalogScope & { handle: string }
  ): Promise<ResourceDescription | ResourceCatalogRefusal>
  read(
    input: CatalogScope & {
      handle: string
      key?: string
      fields?: string[]
      from?: string
      maxBytes?: number
    }
  ): Promise<ResourceReading | ResourceCatalogRefusal>
}

/** Add these to the tools of the plugin's own catalog. */
export const RESOURCE_TOOLS: {
  name: string
  description: string
  inputSchema: {
    type: 'object'
    properties: Record<string, unknown>
    required?: string[]
    additionalProperties: false
  }
}[]
/** Add this to the instructions of the plugin's own skill. */
export const RESOURCE_TOOL_INSTRUCTIONS: string

/** Answers a tool request for one of `RESOURCE_TOOLS`. Null for any other tool. */
export function runResourceTool(
  ctx: { resourceCatalog: ResourceCatalogContext },
  request: unknown,
  scope: CatalogScope
): Promise<
  | { ok: true; value: ResourceCatalogPage | ResourceDescription | ResourceReading }
  | { ok: false; code: string; message: string; details?: { retryAfterMs: number } }
  | null
>

/** One delivered or offered resource in an agent-facing effective manifest. */
export type AgentManifestItem = {
  resourceId: string
  kind: string
  policy: 'required' | 'on-demand' | 'reference' | 'evidence' | 'human-only'
  disposition: 'delivered' | 'handle-offered' | 'reference-only' | 'evidence'
  revision: number
  bindingRevision: number
  deliveredBytes: number
  readCostBytes: number
  title?: string
  handle?: string
  evidence?: { id: string; revision: string; digest: string }
  instructionAuthority: 'none'
  /** The reviewed text of a delivered required input. Absent for handles and evidence. */
  text?: string
}

/** What Project Resources resolved for a chat now. Unavailable is explicit, never empty;
 *  denied means the plugin was asked and refused or could not be verified. */
export type AgentManifestResult =
  | {
      status: 'available'
      items: AgentManifestItem[]
      unresolved: { resourceId: string; reason: string }[]
      checkedAt: number
    }
  | { status: 'unavailable' | 'denied' }
