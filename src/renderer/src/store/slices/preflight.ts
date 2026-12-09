import type { StateCreator } from 'zustand'
import type { PreflightRuntimeContext, PreflightStatus } from '../../../../preload/api-types'
import type { AppState } from '../types'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { defaultScopeHost } from '@/lib/default-creation-host'
import { getActiveWorkspaceOwnerTarget } from '@/lib/resolved-worktree-execution-host'
import {
  getLocalPreflightContext,
  localPreflightContextKey,
  type LocalPreflightContext
} from '@/lib/local-preflight-context'

/** The host a preflight answer came from, and whether it follows the focused workspace. */
export type PreflightStatusHost = { target: RuntimeClientTarget; followsWorkspace: boolean }

export type PreflightSlice = {
  preflightStatus: PreflightStatus | null
  preflightStatusHost: PreflightStatusHost | null
  preflightStatusChecked: boolean
  preflightStatusContextKey: string | null
  preflightStatusLoading: boolean
  preflightStatusError: string | null

  refreshPreflightStatus: (options?: { force?: boolean }) => Promise<void>
  invalidatePreflightStatus: () => void
}

let nonForcedPreflightRequest: { key: string; promise: Promise<void> } | null = null
let forcedPreflightRequest: { key: string; promise: Promise<void> } | null = null
let latestPreflightRequestId = 0

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Failed to check integrations.'
}

function buildPreflightArgs(
  force: boolean,
  context: LocalPreflightContext
): (PreflightRuntimeContext & { force?: boolean }) | undefined {
  const wslDistro = context?.wslDistro
  const wslDefault = context?.wslDefault === true
  const projectRuntime = context?.projectRuntime
  if (!force && !wslDistro && !wslDefault && !projectRuntime) {
    return undefined
  }
  return {
    ...(force ? { force: true } : {}),
    ...(projectRuntime ? { projectRuntime } : {}),
    ...(wslDistro ? { wslDistro } : {}),
    ...(wslDefault ? { wslDefault: true } : {})
  }
}

export const createPreflightSlice: StateCreator<AppState, [], [], PreflightSlice> = (set, get) => ({
  preflightStatus: null,
  preflightStatusHost: null,
  preflightStatusChecked: false,
  preflightStatusContextKey: null,
  preflightStatusLoading: false,
  preflightStatusError: null,

  invalidatePreflightStatus: () => {
    latestPreflightRequestId += 1
    nonForcedPreflightRequest = null
    forcedPreflightRequest = null
    set({
      preflightStatus: null,
      preflightStatusHost: null,
      preflightStatusChecked: false,
      preflightStatusContextKey: null,
      preflightStatusLoading: false,
      preflightStatusError: null
    })
  },

  refreshPreflightStatus: async (options) => {
    const force = options?.force === true
    const context = getLocalPreflightContext(get())
    const contextKey = localPreflightContextKey(context)
    if (!force && forcedPreflightRequest?.key === contextKey) {
      return forcedPreflightRequest.promise
    }
    if (!force && nonForcedPreflightRequest?.key === contextKey) {
      return nonForcedPreflightRequest.promise
    }
    if (force && forcedPreflightRequest?.key === contextKey) {
      return forcedPreflightRequest.promise
    }

    const requestId = ++latestPreflightRequestId
    const contextChanged = get().preflightStatusContextKey !== contextKey
    // Why: the host the context key names: the focused workspace's owner, else the default scope host.
    const workspaceTarget = getActiveWorkspaceOwnerTarget(get())
    const runtimeTarget = workspaceTarget ?? defaultScopeHost(get().settings)
    const statusHost = { target: runtimeTarget, followsWorkspace: workspaceTarget !== null }
    const preflightArgs = buildPreflightArgs(force, context)
    // a background re-ask keeps the shown answer; only a Re-check or a new context shows checking
    const revalidating =
      !force && !contextChanged && get().preflightStatus !== null && !get().preflightStatusError
    set({
      preflightStatus: contextChanged ? null : get().preflightStatus,
      preflightStatusHost: contextChanged ? null : get().preflightStatusHost,
      preflightStatusChecked: contextChanged ? false : get().preflightStatusChecked,
      preflightStatusLoading: !revalidating,
      preflightStatusError: null
    })

    const localPreflightCheck = window.api?.preflight?.check
    const request = (
      runtimeTarget.kind === 'environment'
        ? callRuntimeRpc<PreflightStatus>(runtimeTarget, 'preflight.check', force ? { force } : {})
        : localPreflightCheck
          ? localPreflightCheck(preflightArgs)
          : Promise.reject(new Error('Desktop preflight API is unavailable.'))
    )
      .then((status) => {
        if (requestId !== latestPreflightRequestId) {
          return
        }
        set({
          preflightStatus: status,
          preflightStatusHost: statusHost,
          preflightStatusChecked: true,
          preflightStatusContextKey: contextKey,
          preflightStatusLoading: false,
          preflightStatusError: null
        })
      })
      .catch((error) => {
        if (requestId !== latestPreflightRequestId) {
          return
        }
        set({
          preflightStatusChecked: true,
          preflightStatusContextKey: contextKey,
          preflightStatusLoading: false,
          preflightStatusError: getErrorMessage(error)
        })
      })
      .finally(() => {
        if (!force && nonForcedPreflightRequest?.promise === request) {
          nonForcedPreflightRequest = null
        }
        if (force && forcedPreflightRequest?.promise === request) {
          forcedPreflightRequest = null
        }
      })

    if (!force) {
      nonForcedPreflightRequest = { key: contextKey, promise: request }
    } else {
      forcedPreflightRequest = { key: contextKey, promise: request }
    }

    return request
  }
})
