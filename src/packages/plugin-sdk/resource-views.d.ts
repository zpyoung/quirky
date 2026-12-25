import type { ResourceRecord, ResourceUnavailableReason } from './live-resources.js'

/** `money` reads millionths of the currency in `currency`. `time` reads a date or milliseconds. */
type ShownField = {
  /** One declared field path of the source's schema. */
  field: string
  format?: 'text' | 'number' | 'money' | 'time'
  /** The path that holds the currency. Only `money` has one, and it needs it. */
  currency?: string
}
export type ResourceViewBinding = ShownField & { source: string; record: string }
export type ResourceViewLeaf =
  | { template: 'note'; text: string }
  | { template: 'metric'; label: string; value: ResourceViewBinding; detail?: ResourceViewBinding }
  | {
      template: 'progress'
      label: string
      done: ResourceViewBinding
      total: ResourceViewBinding
    }
  | { template: 'facts'; label: string; items: { label: string; value: ResourceViewBinding }[] }
  | {
      template: 'table'
      label: string
      source: string
      /** Every record whose ID starts with this is a row. */
      records: string
      columns: (ShownField & { label: string })[]
    }
type ResourceViewColumns = { template: 'columns'; blocks: ResourceViewLeaf[] }
export type ResourceViewBlock =
  | ResourceViewLeaf
  | ResourceViewColumns
  | { template: 'section'; label: string; blocks: (ResourceViewLeaf | ResourceViewColumns)[] }

/** Data only. The host refuses anything that isn't listed here, code, markup and links included. */
export type ResourceViewDefinition = {
  version: 1
  title: string
  /** What someone reads where the view itself can't be drawn. */
  description: string
  /** Up to four resources that this plugin may read. */
  sources: { id: string; provider: string; type: string; key: string; schema: number }[]
  blocks: ResourceViewBlock[]
}

/** Safe to store: it names a saved view, holds nothing of it and gives no access. */
export type ResourceViewReference = {
  /** The plugin whose agent proposed the view. */
  pluginKey: string
  viewId: string
}
export type SavedResourceView = {
  viewId: string
  /** Goes up with every change that the owner approves. */
  revision: number
  title: string
  savedAt: number
}

export type ResourceViewSourceReading = {
  id: string
  provider: string
  type: string
  key: string
  schema: number
  state: 'current' | 'stale' | 'unavailable'
  /** `not_permitted` says nothing about whether the resource exists. */
  reason: ResourceUnavailableReason | 'not_permitted' | null
  observedAt: number | null
  /** The fields that the view takes from this source and that this reader may see. */
  fields: string[]
  /** The other fields that it takes. Nothing of them is in `records`. */
  withheld: string[]
  /** Only the records and fields that the view uses. */
  records: ResourceRecord[]
}
export type ResourceViewReading = {
  status: 'open'
  viewId: string
  /** Null while it waits for the owner's review. */
  revision: number | null
  definition: ResourceViewDefinition
  /** No source was read, and every value is a placeholder. */
  isSample: boolean
  sources: ResourceViewSourceReading[]
}
export type ResourceViewUnavailable = {
  status: 'unavailable'
  /** `missing` covers a view that was removed, was never saved or isn't shared with this plugin. */
  reason: 'missing' | 'storage_unavailable'
}

export type ResourceViewPreviewResult =
  | {
      status: 'previewed'
      viewId: string
      /** Whether the owner sees it in the chat of the agent that asked. It is in Saved views too. */
      inChat: boolean
      /** The owner has until then to review it. Nothing is saved before that. */
      expiresAt: number
    }
  | { status: 'refused'; problems: { path: string; message: string }[] }
  | { status: 'unavailable'; reason: 'missing' | 'storage_unavailable' }
  | { status: 'unavailable'; reason: 'rate_limited'; retryAfterMs: number }

/** Needs `resourceViews@1`. No method here can save, change or remove a view. */
export type ResourceViewsContext = {
  /** Asks the owner to review a view that an agent composed. */
  preview(input: {
    projectKey: string
    definition: ResourceViewDefinition
    /** Proposes the next revision of a saved view of this plugin. */
    revises?: string
    /** Shows placeholders instead of live data. */
    sample?: boolean
  }): Promise<ResourceViewPreviewResult>
  /** This plugin's own saved views in the project. Previews are not among them. */
  list(input: {
    projectKey: string
  }): Promise<{ status: 'listed'; views: SavedResourceView[] } | ResourceViewUnavailable>
  /**
   * Opens a saved view under today's grants. Another plugin's view has to be shared with this one,
   * and shows only what both plugins may read.
   */
  open(input: {
    projectKey: string
    view: ResourceViewReference
  }): Promise<ResourceViewReading | ResourceViewUnavailable>
}

/** Add these to the tools of the plugin's own catalog. */
export const RESOURCE_VIEW_TOOLS: {
  name: string
  description: string
  inputSchema: {
    type: 'object'
    properties: Record<string, unknown>
    required?: string[]
    additionalProperties: false
  }
}[]
/** Add this to the instructions of the plugin's own skill, after those of the resource tools. */
export const RESOURCE_VIEW_TOOL_INSTRUCTIONS: string

/** Answers a tool request for one of `RESOURCE_VIEW_TOOLS`. Null for any other tool. */
export function runResourceViewTool(
  ctx: { resourceViews: Pick<ResourceViewsContext, 'preview' | 'list'> },
  request: unknown,
  scope: { projectKey: string }
): Promise<
  | {
      ok: true
      value:
        | Extract<ResourceViewPreviewResult, { status: 'previewed' }>
        | { status: 'listed'; views: SavedResourceView[] }
    }
  | {
      ok: false
      code: string
      message: string
      details?: { problems: { path: string; message: string }[] } | { retryAfterMs: number }
    }
  | null
>
