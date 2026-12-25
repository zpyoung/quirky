import { PINNED_VIEW } from '../../packages/plugin-sdk/resource-views-fixtures'
import type {
  ResourceViewChangeAnswer,
  ResourceViewDecisionAnswer,
  ResourceViewEntries,
  ResourceViewOpenAnswer
} from './resource-view-review'

export const VIEW = PINNED_VIEW.reference.viewId
export const VIEW_TITLE = PINNED_VIEW.granted.definition.title
const PLUGIN = { pluginKey: PINNED_VIEW.reference.pluginKey, pluginName: 'Run History' }

/** The owner's side of a host with one proposed view. Tests change `state` as the host would. */
export function resourceViewOwnerHost() {
  const state: {
    isWaiting: boolean
    canSave: boolean
    revision: number | null
    isRevoked: boolean
    token: string
  } = { isWaiting: true, canSave: true, revision: null, isRevoked: false, token: 'review-1' }
  const requested: { method: string; params: unknown }[] = []

  const list = (): ResourceViewEntries => ({
    projectKey: 'folder:alpha',
    views:
      state.isWaiting || state.revision
        ? [
            {
              ...PLUGIN,
              viewId: VIEW,
              title: VIEW_TITLE,
              revision: state.revision,
              savedAt: state.revision && 1_768_469_400_000,
              isWaiting: state.isWaiting,
              earlier: []
            }
          ]
        : []
  })
  const open = (proposal: boolean): ResourceViewOpenAnswer => {
    if (proposal ? !state.isWaiting : !state.revision) {
      return PINNED_VIEW.removed
    }
    const { canSave, token, revision } = state
    return {
      ...(state.isRevoked ? PINNED_VIEW.revoked : PINNED_VIEW.granted),
      ...PLUGIN,
      revision: proposal ? null : revision,
      review: proposal ? { token, canSave, revises: revision, expiresAt: 1_768_555_800_000 } : null
    }
  }
  const decide = (token: unknown, decision: unknown): ResourceViewDecisionAnswer => {
    if (token !== state.token) {
      return { status: 'refused', reason: 'stale_review' }
    }
    state.isWaiting = false
    if (decision !== 'save') {
      return { status: 'declined' }
    }
    state.revision = (state.revision ?? 0) + 1
    return { status: 'saved', revision: state.revision }
  }
  const change = (): ResourceViewChangeAnswer => {
    state.revision = null
    return { status: 'removed' }
  }
  return {
    state,
    requested,
    answer(method: string, params: unknown): unknown {
      requested.push({ method, params })
      const input: Record<string, unknown> = { ...(typeof params === 'object' ? params : {}) }
      switch (method) {
        case 'plugins.resourceViews.list':
          return list()
        case 'plugins.resourceViews.open':
          return open(input.proposal === true)
        case 'plugins.resourceViews.decide':
          return decide(input.token, input.decision)
        case 'plugins.resourceViews.change':
          return change()
        default:
          throw new Error(`Saved views asked for ${method}`)
      }
    }
  }
}
