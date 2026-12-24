import type { PRCheckDetail, PRCheckRunDetails } from '../../../shared/github/check-types'
import { structuralValuesEqual } from '../../../shared/structural-value-equality'
import { getCheckDetailsKey } from './github/pr-check-presentation'

export type CheckDetailsLoadState = {
  requestId?: number
  loading: boolean
  details: PRCheckRunDetails | null
  error: string | null
}

declare const checksContextOwnerBrand: unique symbol

/** Identity minted per checks context; only its reference is ever compared. */
export type GitHubChecksContextOwner = object & { readonly [checksContextOwnerBrand]?: never }

export type GitHubChecksTabState = {
  contextKey: string
  contextOwner: GitHubChecksContextOwner
  sourceChecks: GitHubChecksSource
  localChecks: PRCheckDetail[] | null
  expandedCheckKey: string | null
  detailsByCheckKey: Record<string, CheckDetailsLoadState>
}

type GitHubChecksSource = readonly PRCheckDetail[] | null | undefined

export function createGitHubChecksTabState(
  sourceChecks: GitHubChecksSource,
  contextKey: string
): GitHubChecksTabState {
  return {
    contextKey,
    contextOwner: {},
    sourceChecks,
    localChecks: null,
    expandedCheckKey: null,
    detailsByCheckKey: {}
  }
}

export function resolveGitHubChecksTabState(
  state: GitHubChecksTabState,
  sourceChecks: GitHubChecksSource,
  contextKey: string
): GitHubChecksTabState {
  if (state.contextKey !== contextKey) {
    return createGitHubChecksTabState(sourceChecks, contextKey)
  }
  if (state.sourceChecks === sourceChecks) {
    return state
  }
  const previousChecks = new Map(
    (state.localChecks ?? state.sourceChecks ?? []).map((check) => [
      getCheckDetailsKey(check),
      check
    ])
  )
  const unchangedKeys = new Set(
    (sourceChecks ?? [])
      .filter((check) =>
        structuralValuesEqual(previousChecks.get(getCheckDetailsKey(check)), check)
      )
      .map(getCheckDetailsKey)
  )
  return {
    ...state,
    sourceChecks,
    localChecks: null,
    expandedCheckKey:
      state.expandedCheckKey && unchangedKeys.has(state.expandedCheckKey)
        ? state.expandedCheckKey
        : null,
    detailsByCheckKey: Object.fromEntries(
      Object.entries(state.detailsByCheckKey).filter(([key]) => unchangedKeys.has(key))
    )
  }
}

export function resetGitHubChecksTabForSource(
  state: GitHubChecksTabState,
  sourceChecks: GitHubChecksSource = state.sourceChecks
): GitHubChecksTabState {
  return {
    contextKey: state.contextKey,
    contextOwner: state.contextOwner,
    sourceChecks,
    localChecks: null,
    expandedCheckKey: null,
    detailsByCheckKey: {}
  }
}

export function updateGitHubChecksTabLocalChecks(
  state: GitHubChecksTabState,
  localChecks: PRCheckDetail[]
): GitHubChecksTabState {
  return {
    ...state,
    localChecks
  }
}

export function toggleGitHubChecksTabExpandedKey(
  state: GitHubChecksTabState,
  key: string
): GitHubChecksTabState {
  return {
    ...state,
    expandedCheckKey: state.expandedCheckKey === key ? null : key
  }
}

/**
 * Unfenced write: an entry stored without a `requestId` silently drops the
 * settlement of any request already in flight for that key. Use
 * `beginGitHubChecksTabDetails` whenever a settlement is expected.
 */
export function updateGitHubChecksTabDetails(
  state: GitHubChecksTabState,
  key: string,
  details: CheckDetailsLoadState
): GitHubChecksTabState {
  return {
    ...state,
    detailsByCheckKey: {
      ...state.detailsByCheckKey,
      [key]: details
    }
  }
}

export function beginGitHubChecksTabDetails(
  state: GitHubChecksTabState,
  key: string,
  requestId: number
): GitHubChecksTabState {
  const current = state.detailsByCheckKey[key]
  return updateGitHubChecksTabDetails(state, key, {
    requestId,
    loading: true,
    details: null,
    error: current?.error ?? null
  })
}

/**
 * A context change is fenced indirectly: `resolveGitHubChecksTabState` swaps in
 * a state with an empty `detailsByCheckKey`, so requests from the old context
 * find no owning entry here and settle into nothing.
 */
export function settleGitHubChecksTabDetails(
  state: GitHubChecksTabState,
  key: string,
  requestId: number,
  details: Omit<CheckDetailsLoadState, 'requestId'>
): GitHubChecksTabState {
  if (state.detailsByCheckKey[key]?.requestId !== requestId) {
    return state
  }
  return updateGitHubChecksTabDetails(state, key, { ...details, requestId })
}
