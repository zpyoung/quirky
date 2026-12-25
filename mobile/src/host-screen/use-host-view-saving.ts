import { useCallback, type RefObject } from 'react'
import {
  WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY,
  WORKTREE_TAGS_RUNTIME_CAPABILITY
} from '../../../src/shared/worktree-runtime-capabilities'
import {
  omitUiFieldsUnsupportedByOlderHost,
  type SavedWorkspaceView
} from '../../../src/shared/workspace-view/workspace-view-ui'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import {
  savedViewsAfterSave,
  viewAfterSave,
  type ViewSaveRequest
} from '../worktree/workspace-view-saving'
import type { MobileViewState } from '../worktree/workspace-view-settings'
import { hostViewSettingsRead, hostViewSettingsWrite } from './host-screen-operations'

const OFFLINE_ERROR = 'Reconnect to save this view.'
const REFUSED_ERROR = 'The desktop did not take that view.'
const GONE_ERROR = 'That view was deleted on another device. Save this as a new view.'
const UNCONFIRMED_ERROR = 'Could not confirm the save. Try again.'

type ViewSaveOutcome =
  /** `views` is the desktop's whole list now. */
  { ok: true; views: readonly unknown[] } | { ok: false; error: string }

/** Writes a save of `shown` into the desktop's list, over whatever it holds at that moment. */
export async function sendViewSave(
  client: RpcClient,
  request: ViewSaveRequest,
  shown: MobileViewState,
  hostCapabilities: readonly string[]
): Promise<ViewSaveOutcome> {
  try {
    // Read first: `ui.set` replaces the whole list, and another device may have saved to it.
    const read = hostViewSettingsRead.interpret(
      await hostViewSettingsRead.request(client, undefined, { failWhenDisconnected: true })
    )
    // A list the desktop did not send must not be replaced by one holding only this save.
    const hostViews = read.accepted ? read.value.savedWorkspaceViews : undefined
    if (!hostViews) {
      return { ok: false, error: REFUSED_ERROR }
    }
    const views = savedViewsAfterSave(hostViews, shown, request)
    if (!views) {
      return { ok: false, error: request.kind === 'changes' ? GONE_ERROR : REFUSED_ERROR }
    }
    const reply = await hostViewSettingsWrite.request(
      client,
      omitUiFieldsUnsupportedByOlderHost(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every entry but this save goes back exactly as this host sent it, and its strict ui.set checks each one.
        { savedWorkspaceViews: views as SavedWorkspaceView[] },
        true,
        hostCapabilities.includes(WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY)
      ),
      { failWhenDisconnected: true }
    )
    return reply.ok ? { ok: true, views } : { ok: false, error: REFUSED_ERROR }
  } catch {
    return { ok: false, error: UNCONFIRMED_ERROR }
  }
}

/** Saves views to the paired desktop's list; which view shows stays each device's own. */
export function useHostViewSaving(args: {
  client: RpcClient | null
  connState: ConnectionState
  hostCapabilities: readonly string[]
  viewRef: RefObject<MobileViewState>
  clientRef: RefObject<RpcClient | null>
  /** Shows a save that landed, ahead of any view read already on its way. */
  applySavedView: (next: MobileViewState) => void
}) {
  const { client, connState, hostCapabilities, viewRef, clientRef, applySavedView } = args
  const canSaveViews = hostCapabilities.includes(WORKTREE_TAGS_RUNTIME_CAPABILITY)

  /** Answers why the save failed, or null once the desktop holds the view. */
  const saveView = useCallback(
    async (request: ViewSaveRequest): Promise<string | null> => {
      if (!client || connState !== 'connected') {
        return OFFLINE_ERROR
      }
      // Taken now: the user can switch views before the desktop answers.
      const sent = viewRef.current
      const outcome = await sendViewSave(client, request, sent, hostCapabilities)
      if (!outcome.ok) {
        return outcome.error
      }
      if (clientRef.current === client) {
        applySavedView(viewAfterSave(viewRef.current, sent, outcome.views, request))
      }
      return null
    },
    [client, connState, hostCapabilities, viewRef, clientRef, applySavedView]
  )

  return { canSaveViews, saveView }
}
