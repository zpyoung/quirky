import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { TuiAgent } from '../../../../shared/tui-agent'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import { localPreflightContextKey } from '@/lib/local-preflight-context-key'
import * as contextEviction from './local-agent-context-eviction'
import { getLegacyLoadingPatch, getSupersededDetectPatch } from './local-agent-legacy-loading'
import { createEmptyLocalDetectedAgentState } from './local-detected-agent-store-state'
import type { LocalDetectedAgentState } from './local-detected-agent-store-state'

type LocalDetectedAgentStateCreator = StateCreator<AppState, [], [], LocalDetectedAgentState>

export const createLocalDetectedAgentState: LocalDetectedAgentStateCreator = (set, get) => {
  const detectPromises = new Map<string, Promise<TuiAgent[]>>()
  const refreshPromises = new Map<string, Promise<TuiAgent[]>>()
  const failedDetectContextKeys = new Set<string>()
  let detectedContextKey: string | null = null
  let legacyDetectContextKey: string | null = null
  let legacyRefreshContextKey: string | null = null

  const actions = {
    ...createEmptyLocalDetectedAgentState(),

    ensureNativeDetectedAgents: (): Promise<TuiAgent[]> =>
      actions.ensureDetectedAgents(undefined, true),
    ensureDetectedAgents: (worktreeId?: string | null, nativeHost = false): Promise<TuiAgent[]> => {
      const isFloating = nativeHost || worktreeId === FLOATING_TERMINAL_WORKTREE_ID
      const contextKey = localPreflightContextKey(undefined)
      const existing = get().localDetectedAgentIdsByContext[contextKey]
      const inflightRefresh = refreshPromises.get(contextKey)
      if (inflightRefresh) {
        if (!isFloating) {
          legacyRefreshContextKey = contextKey
        }
        return inflightRefresh
      }
      if (existing != null && !failedDetectContextKeys.has(contextKey)) {
        if (!isFloating) {
          detectedContextKey = contextKey
          const state = get()
          if (state.detectedAgentIds !== existing || state.isDetectingAgents) {
            set({ detectedAgentIds: existing, isDetectingAgents: false })
          }
        }
        return Promise.resolve(existing)
      }
      const exposeInflightToLegacy = (): void => {
        if (!isFloating) {
          legacyDetectContextKey = contextKey
        }
        if (isFloating) {
          return
        }
        const state = get()
        const patch = getLegacyLoadingPatch(state, detectedContextKey === contextKey, 'detect')
        if (patch) {
          set(patch)
        }
      }
      const inflight = detectPromises.get(contextKey)
      if (inflight) {
        exposeInflightToLegacy()
        return inflight
      }
      if (!isFloating) {
        legacyDetectContextKey = contextKey
      }
      set((state) => ({
        ...(isFloating
          ? {}
          : (getLegacyLoadingPatch(state, detectedContextKey === contextKey, 'detect') ?? {})),
        localDetectedAgentIdsByContext: {
          ...state.localDetectedAgentIdsByContext,
          [contextKey]: existing ?? null
        },
        isDetectingLocalAgentsByContext: {
          ...state.isDetectingLocalAgentsByContext,
          [contextKey]: true
        }
      }))
      const pending = window.api.preflight
        .detectAgents()
        .then((ids) => {
          const typed = ids as TuiAgent[]
          if (detectPromises.get(contextKey) === pending) {
            failedDetectContextKeys.delete(contextKey)
            const exposeToLegacy = legacyDetectContextKey === contextKey
            if (exposeToLegacy) {
              legacyDetectContextKey = null
              detectedContextKey = contextKey
            }
            set((state) => ({
              ...(exposeToLegacy ? { detectedAgentIds: typed, isDetectingAgents: false } : {}),
              localDetectedAgentIdsByContext: {
                ...state.localDetectedAgentIdsByContext,
                [contextKey]: typed
              },
              isDetectingLocalAgentsByContext: contextEviction.removeLocalAgentContextEntry(
                state.isDetectingLocalAgentsByContext,
                contextKey
              )
            }))
          }
          return typed
        })
        .catch(() => {
          if (detectPromises.get(contextKey) === pending) {
            failedDetectContextKeys.add(contextKey)
            const exposeToLegacy = legacyDetectContextKey === contextKey
            if (exposeToLegacy) {
              legacyDetectContextKey = null
            }
            set((state) => ({
              ...(exposeToLegacy ? { detectedAgentIds: [], isDetectingAgents: false } : {}),
              localDetectedAgentIdsByContext: {
                ...state.localDetectedAgentIdsByContext,
                [contextKey]: []
              },
              isDetectingLocalAgentsByContext: contextEviction.removeLocalAgentContextEntry(
                state.isDetectingLocalAgentsByContext,
                contextKey
              )
            }))
          }
          return [] as TuiAgent[]
        })
        .finally(() => {
          if (detectPromises.get(contextKey) === pending) {
            detectPromises.delete(contextKey)
          }
        })
      detectPromises.set(contextKey, pending)
      return pending
    },

    refreshDetectedAgents: (worktreeId?: string | null) => {
      const isFloating = worktreeId === FLOATING_TERMINAL_WORKTREE_ID
      const contextKey = localPreflightContextKey(undefined)
      const cached = get().localDetectedAgentIdsByContext[contextKey]
      const hadUsableCache = cached != null && !failedDetectContextKeys.has(contextKey)
      const exposeInflightToLegacy = (): void => {
        if (!isFloating) {
          legacyRefreshContextKey = contextKey
        }
        if (isFloating) {
          return
        }
        const state = get()
        const patch = getLegacyLoadingPatch(state, detectedContextKey === contextKey, 'refresh')
        if (patch) {
          set(patch)
        }
      }
      const inflight = refreshPromises.get(contextKey)
      if (inflight) {
        exposeInflightToLegacy()
        return inflight
      }
      if (!isFloating) {
        legacyRefreshContextKey = contextKey
      }
      const supersedesDetect = detectPromises.delete(contextKey)
      const clearsLegacyDetect = legacyDetectContextKey === contextKey
      if (clearsLegacyDetect) {
        legacyDetectContextKey = null
      }
      set((state) => ({
        ...(isFloating
          ? {}
          : (getLegacyLoadingPatch(state, detectedContextKey === contextKey, 'refresh') ?? {})),
        ...getSupersededDetectPatch(state, contextKey, supersedesDetect, clearsLegacyDetect),
        isRefreshingLocalAgentsByContext: {
          ...state.isRefreshingLocalAgentsByContext,
          [contextKey]: true
        }
      }))
      const pending = window.api.preflight
        .refreshAgents()
        .then((result) => {
          const typed = result.agents as TuiAgent[]
          if (refreshPromises.get(contextKey) === pending) {
            failedDetectContextKeys.delete(contextKey)
            const exposeToLegacy = legacyRefreshContextKey === contextKey
            if (exposeToLegacy) {
              legacyRefreshContextKey = null
              detectedContextKey = contextKey
            }
            set((state) => ({
              ...(exposeToLegacy
                ? {
                    detectedAgentIds: typed,
                    isRefreshingAgents: false,
                    pathSource: result.pathSource,
                    pathFailureReason: result.pathFailureReason
                  }
                : {}),
              localDetectedAgentIdsByContext: {
                ...state.localDetectedAgentIdsByContext,
                [contextKey]: typed
              },
              isRefreshingLocalAgentsByContext: contextEviction.removeLocalAgentContextEntry(
                state.isRefreshingLocalAgentsByContext,
                contextKey
              )
            }))
          }
          return typed
        })
        .catch(() => {
          const fallback = get().localDetectedAgentIdsByContext[contextKey] ?? []
          if (refreshPromises.get(contextKey) === pending) {
            if (!hadUsableCache) {
              failedDetectContextKeys.add(contextKey)
            }
            const exposeToLegacy = legacyRefreshContextKey === contextKey
            if (exposeToLegacy) {
              legacyRefreshContextKey = null
              detectedContextKey = contextKey
            }
            set((state) => ({
              ...(exposeToLegacy ? { detectedAgentIds: fallback, isRefreshingAgents: false } : {}),
              localDetectedAgentIdsByContext: {
                ...state.localDetectedAgentIdsByContext,
                [contextKey]: fallback
              },
              isRefreshingLocalAgentsByContext: contextEviction.removeLocalAgentContextEntry(
                state.isRefreshingLocalAgentsByContext,
                contextKey
              )
            }))
          }
          return fallback
        })
        .finally(() => {
          if (refreshPromises.get(contextKey) === pending) {
            refreshPromises.delete(contextKey)
          }
        })
      refreshPromises.set(contextKey, pending)
      return pending
    }
  }
  return actions
}
