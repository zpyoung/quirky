import type { prepareWebSessionTabsSnapshotUnified } from './apply-preparation-unified'
import {
  browserCertificateFailureEqual,
  optionalRuntimeBrowserPlacementsEqual,
  sameBrowserPages
} from './state-equality-tabs'
import { writableWebSessionTabsRecord } from './state-equality-core'
import { markWebSessionBrowserPlacementAdopted } from '../web-session-browser-placement'
import { mirrorBrowserAgentPageActive } from '../../components/browser-pane/agent-cursor/browser-agent-activity-state'
import type { WebSessionTabsSyncState, WebSessionTabsBatchContext } from './state'

export type BrowserRecordInput = Pick<
  ReturnType<typeof prepareWebSessionTabsSnapshotUnified>,
  | 'state'
  | 'batchContext'
  | 'environmentId'
  | 'worktreeId'
  | 'mirroredBrowserTabs'
  | 'removedBrowserWorkspaceIds'
  | 'retainedBrowserTabs'
  | 'nextBrowserTabs'
>

type BrowserAudioRecord = 'browserAudiblePageIds' | 'browserAudioMutedTabIds'

function withAudioFlag(
  state: WebSessionTabsSyncState,
  batchContext: WebSessionTabsBatchContext | undefined,
  key: BrowserAudioRecord,
  current: WebSessionTabsSyncState[BrowserAudioRecord],
  id: string,
  enabled: boolean
): WebSessionTabsSyncState[BrowserAudioRecord] {
  if (Boolean(current?.[id]) === enabled) {
    return current
  }
  const writable =
    current && current !== state[key]
      ? current
      : writableWebSessionTabsRecord(state, key, batchContext)
  if (enabled) {
    writable[id] = true
  } else {
    delete writable[id]
  }
  return writable
}

/** Reconcile browser page records, remote handles, and certificate failures. */
export function applyBrowserRecordUpdates<Input extends BrowserRecordInput>(context: Input) {
  const {
    state,
    batchContext,
    environmentId,
    worktreeId,
    mirroredBrowserTabs,
    removedBrowserWorkspaceIds,
    retainedBrowserTabs,
    nextBrowserTabs
  } = context

  let nextBrowserPagesByWorkspace = state.browserPagesByWorkspace
  let nextRemoteBrowserPageHandlesByPageId = state.remoteBrowserPageHandlesByPageId
  let nextBrowserCertificateFailuresByPageId = state.browserCertificateFailuresByPageId
  let nextBrowserAudiblePageIds = state.browserAudiblePageIds
  let nextBrowserAudioMutedTabIds = state.browserAudioMutedTabIds

  if (removedBrowserWorkspaceIds.size > 0) {
    const nextBrowserWorkspaceIds = new Set(nextBrowserTabs?.map((tab) => tab.id) ?? [])
    const nextBrowserPageIds = new Set(mirroredBrowserTabs.map((entry) => entry.page.id))
    for (const workspace of retainedBrowserTabs) {
      for (const page of state.browserPagesByWorkspace[workspace.id] ?? []) {
        nextBrowserPageIds.add(page.id)
      }
    }
    for (const removedWorkspaceId of removedBrowserWorkspaceIds) {
      const pages = nextBrowserPagesByWorkspace[removedWorkspaceId] ?? []
      if (
        !nextBrowserWorkspaceIds.has(removedWorkspaceId) &&
        nextBrowserPagesByWorkspace[removedWorkspaceId]
      ) {
        nextBrowserPagesByWorkspace =
          nextBrowserPagesByWorkspace === state.browserPagesByWorkspace
            ? writableWebSessionTabsRecord(state, 'browserPagesByWorkspace', batchContext)
            : nextBrowserPagesByWorkspace
        delete nextBrowserPagesByWorkspace[removedWorkspaceId]
        nextBrowserAudioMutedTabIds = withAudioFlag(
          state,
          batchContext,
          'browserAudioMutedTabIds',
          nextBrowserAudioMutedTabIds,
          removedWorkspaceId,
          false
        )
      }
      for (const page of pages) {
        if (nextBrowserPageIds.has(page.id)) {
          continue
        }
        mirrorBrowserAgentPageActive(page.id, false, worktreeId)
        nextBrowserAudiblePageIds = withAudioFlag(
          state,
          batchContext,
          'browserAudiblePageIds',
          nextBrowserAudiblePageIds,
          page.id,
          false
        )
        if (nextBrowserCertificateFailuresByPageId[page.id]) {
          nextBrowserCertificateFailuresByPageId =
            nextBrowserCertificateFailuresByPageId === state.browserCertificateFailuresByPageId
              ? writableWebSessionTabsRecord(
                  state,
                  'browserCertificateFailuresByPageId',
                  batchContext
                )
              : nextBrowserCertificateFailuresByPageId
          delete nextBrowserCertificateFailuresByPageId[page.id]
        }
        if (nextRemoteBrowserPageHandlesByPageId[page.id]) {
          nextRemoteBrowserPageHandlesByPageId =
            nextRemoteBrowserPageHandlesByPageId === state.remoteBrowserPageHandlesByPageId
              ? writableWebSessionTabsRecord(
                  state,
                  'remoteBrowserPageHandlesByPageId',
                  batchContext
                )
              : nextRemoteBrowserPageHandlesByPageId
          delete nextRemoteBrowserPageHandlesByPageId[page.id]
        }
      }
    }
  }

  for (const {
    page,
    certificateFailure,
    audible,
    audioMuted,
    agentDriving,
    remotePageId,
    browserProfileId,
    placement
  } of mirroredBrowserTabs) {
    const current = nextBrowserPagesByWorkspace[page.workspaceId] ?? []
    if (!sameBrowserPages(current, [page])) {
      nextBrowserPagesByWorkspace =
        nextBrowserPagesByWorkspace === state.browserPagesByWorkspace
          ? writableWebSessionTabsRecord(state, 'browserPagesByWorkspace', batchContext)
          : nextBrowserPagesByWorkspace
      nextBrowserPagesByWorkspace[page.workspaceId] = [page]
    }
    const currentHandle = nextRemoteBrowserPageHandlesByPageId[page.id]
    if (
      currentHandle?.environmentId !== environmentId ||
      currentHandle.remotePageId !== remotePageId ||
      currentHandle.browserProfileId !== browserProfileId ||
      // A host snapshot is the adoption boundary for a staged handle.
      currentHandle.staged === true ||
      // Restored markers are spent when the host republishes the page.
      currentHandle.restoredFromSession === true ||
      !optionalRuntimeBrowserPlacementsEqual(currentHandle.placement, placement)
    ) {
      nextRemoteBrowserPageHandlesByPageId =
        nextRemoteBrowserPageHandlesByPageId === state.remoteBrowserPageHandlesByPageId
          ? writableWebSessionTabsRecord(state, 'remoteBrowserPageHandlesByPageId', batchContext)
          : nextRemoteBrowserPageHandlesByPageId
      nextRemoteBrowserPageHandlesByPageId[page.id] = {
        environmentId,
        remotePageId,
        ...(browserProfileId ? { browserProfileId } : {}),
        ...(placement ? { placement } : {}),
        ...(placement?.kind === 'client' &&
        currentHandle?.placedOnThisDevice &&
        currentHandle.environmentId === environmentId &&
        currentHandle.remotePageId === remotePageId
          ? { placedOnThisDevice: true as const }
          : {})
      }
    }
    markWebSessionBrowserPlacementAdopted({ environmentId, worktreeId, remotePageId })
    if (
      placement?.kind !== 'client' &&
      !browserCertificateFailureEqual(
        nextBrowserCertificateFailuresByPageId[page.id],
        certificateFailure
      )
    ) {
      nextBrowserCertificateFailuresByPageId =
        nextBrowserCertificateFailuresByPageId === state.browserCertificateFailuresByPageId
          ? writableWebSessionTabsRecord(state, 'browserCertificateFailuresByPageId', batchContext)
          : nextBrowserCertificateFailuresByPageId
      if (certificateFailure) {
        nextBrowserCertificateFailuresByPageId[page.id] = certificateFailure
      } else {
        delete nextBrowserCertificateFailuresByPageId[page.id]
      }
    }
    if (placement?.kind !== 'client') {
      nextBrowserAudiblePageIds = withAudioFlag(
        state,
        batchContext,
        'browserAudiblePageIds',
        nextBrowserAudiblePageIds,
        page.id,
        audible
      )
      nextBrowserAudioMutedTabIds = withAudioFlag(
        state,
        batchContext,
        'browserAudioMutedTabIds',
        nextBrowserAudioMutedTabIds,
        page.workspaceId,
        audioMuted
      )
      mirrorBrowserAgentPageActive(page.id, agentDriving, worktreeId)
    }
  }

  return {
    ...context,
    nextBrowserPagesByWorkspace,
    nextRemoteBrowserPageHandlesByPageId,
    nextBrowserCertificateFailuresByPageId,
    nextBrowserAudiblePageIds,
    nextBrowserAudioMutedTabIds
  }
}
