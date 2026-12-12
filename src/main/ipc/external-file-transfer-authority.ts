import { isTrustedBrowserMainFrame } from './browser-renderer-trust'

/**
 * Refuses a local-file read for upload or import unless it comes from the registered app
 * window's own main frame. Call before touching any renderer-supplied path.
 */
export function assertTrustedExternalFileTransfer(event: Electron.IpcMainInvokeEvent): void {
  if (!isTrustedBrowserMainFrame(event)) {
    throw new Error('Not authorized to read local files for transfer.')
  }
}
