import type {
  ResourceViewDefinition,
  ResourceViewReading,
  ResourceViewReference,
  ResourceViewUnavailable
} from './resource-views.js'

/** A cost and progress view of one pipeline run. */
export const RUN_COST_VIEW: ResourceViewDefinition

/** Data only, so the host and every plugin that pins views run the same case. */
export const PINNED_VIEW: {
  /** What a consumer stores: the owning plugin, an ID and the revision that was pinned. */
  pin: { kind: 'record'; pluginKey: string; type: 'view'; id: string; revision: string }
  reference: ResourceViewReference
  granted: ResourceViewReading
  revoked: ResourceViewReading
  removed: ResourceViewUnavailable
}
