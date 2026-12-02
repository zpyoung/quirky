import { WORKTREE_TAGS_RUNTIME_CAPABILITY } from '../../../../../shared/worktree-runtime-capabilities'
import { omitUiFieldsUnsupportedByOlderHost } from '../../../../../shared/workspace-view/workspace-view-ui'
import { runtimeEnvironmentSupportsCapability } from '../../../runtime/runtime-rpc-client'
import { isPairedWebClientWindow } from '@/lib/desktop-window-chrome'

type UiUpdate = Parameters<typeof window.api.ui.set>[0]
type UiSend = (update: UiUpdate) => Promise<void>

/**
 * The `ui.set` payload the host this window writes to can accept. A desktop window writes to its own
 * main, which always supports tags; only a paired web client writes to a host that may predate them,
 * and that host's strict schema rejects the whole call over one unknown key.
 */
async function uiUpdateForPairedHost(update: UiUpdate): Promise<UiUpdate> {
  const { requireActiveEnvironmentOrNull } =
    await import('../../../web/preload-api/web-runtime-session')
  const environment = requireActiveEnvironmentOrNull()
  if (!environment) {
    return update
  }
  const supportsTags = await runtimeEnvironmentSupportsCapability(
    environment.id,
    WORKTREE_TAGS_RUNTIME_CAPABILITY
  ).catch(() => false)
  return omitUiFieldsUnsupportedByOlderHost(update, supportsTags)
}

/**
 * Sends a `ui.set`, trimmed for the paired host when this window is a web client. A desktop window
 * sends at once, so its writes keep their order.
 */
export function sendUiUpdateToActiveHost(send: UiSend, update: UiUpdate): Promise<void> {
  if (!isPairedWebClientWindow()) {
    return send(update)
  }
  return uiUpdateForPairedHost(update).then((compatible) =>
    Object.keys(compatible).length > 0 ? send(compatible) : undefined
  )
}
