import type { BrowserSlice, BrowserSliceGet, BrowserSliceSet } from './browser-slice-contract'
import { omitRecordKeys } from '../worktrees/teardown/record-key-omission'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { toRuntimeWorktreeSelector } from '@/runtime/runtime-worktree-selector'
import { BROWSER_AUDIO_MUTE_RUNTIME_CAPABILITY } from '../../../../../shared/browser-runtime-capabilities'

const remoteAudioWrites = new Map<string, Promise<void>>()

export function createBrowserAudioActions(
  set: BrowserSliceSet,
  get: BrowserSliceGet
): Pick<BrowserSlice, 'setBrowserPageAudible' | 'setBrowserTabAudioMuted'> {
  return {
    setBrowserPageAudible: (pageId, audible) => {
      set((s) => {
        if (audible === Boolean(s.browserAudiblePageIds[pageId])) {
          return s
        }
        return {
          browserAudiblePageIds: audible
            ? { ...s.browserAudiblePageIds, [pageId]: true }
            : omitRecordKeys(s.browserAudiblePageIds, [pageId])
        }
      })
    },

    setBrowserTabAudioMuted: (tabId, muted) => {
      const before = get()
      const previous = Boolean(before.browserAudioMutedTabIds[tabId])
      if (muted === previous) {
        return
      }
      const setFlag = (value: boolean): void =>
        set((s) => {
          if (Boolean(s.browserAudioMutedTabIds[tabId]) === value) {
            return s
          }
          return {
            browserAudioMutedTabIds: value
              ? { ...s.browserAudioMutedTabIds, [tabId]: true }
              : omitRecordKeys(s.browserAudioMutedTabIds, [tabId])
          }
        })
      setFlag(muted)
      for (const page of before.browserPagesByWorkspace[tabId] ?? []) {
        const handle = before.remoteBrowserPageHandlesByPageId[page.id]
        if (!handle || handle.placement?.kind === 'client') {
          void window.api.browser.setPageAudioMuted({ browserPageId: page.id, muted })
          continue
        }
        const previousWrite = remoteAudioWrites.get(page.id)
        const write = (previousWrite ?? Promise.resolve())
          .then(async () => {
            const current = get().remoteBrowserPageHandlesByPageId[page.id]
            if (
              !current ||
              current.environmentId !== handle.environmentId ||
              current.remotePageId !== handle.remotePageId
            ) {
              return
            }
            if (
              handle.staged ||
              !(await runtimeEnvironmentSupportsCapability(
                handle.environmentId,
                BROWSER_AUDIO_MUTE_RUNTIME_CAPABILITY
              ))
            ) {
              throw new Error('Host does not support tab mute')
            }
            await callRuntimeRpc(
              { kind: 'environment', environmentId: handle.environmentId },
              'browser.setAudioMuted',
              {
                worktree: toRuntimeWorktreeSelector(page.worktreeId),
                page: handle.remotePageId,
                muted
              },
              { timeoutMs: 10_000, suppressFeatureInteraction: true }
            )
          })
          .catch(() => {
            if (
              remoteAudioWrites.get(page.id) === write &&
              get().browserPagesByWorkspace[tabId]?.some((candidate) => candidate.id === page.id)
            ) {
              setFlag(previous)
            }
          })
          .finally(() => {
            if (remoteAudioWrites.get(page.id) === write) {
              remoteAudioWrites.delete(page.id)
            }
          })
        remoteAudioWrites.set(page.id, write)
      }
    }
  }
}
