import { isRemoteRuntimePtyId } from '../../../../../shared/remote-runtime-pty-id'
import { shouldWritePtyOutputForeground } from './foreground-output-scan'
import type { ConnectPanePtySession } from './connect-pane-pty-session'

/** Only the pane being typed into needs the host's 5ms flush; visible siblings tolerate coarser frames. */
export function syncRemoteOutputCadence(session: ConnectPanePtySession): void {
  if (session.disposed || !isRemoteRuntimePtyId(session.transport.getPtyId())) {
    return
  }
  // lifecycle can sync before deferred output setup installs isActiveSplitPane
  const focused =
    shouldWritePtyOutputForeground(session.deps.isVisibleRef.current) &&
    session.isActiveSplitPane?.() !== false
  session.transport.setOutputCadence?.(focused ? 'focused' : 'background')
}
