import type { WebContents } from 'electron'
import { BROWSER_VIEWER_FILES_CLIENT_CAPABILITY } from '../../shared/browser-runtime-capabilities'
import { BrowserError } from './browser-error'
import { acquireElectronDebugger } from './electron-debugger-lease'
import { runOutsideRemoteCliBrowserScope } from '../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { getActiveRpcCaller, getActiveRpcCallerTransport } from '../runtime/rpc/rpc-active-caller'
import {
  browserViewerFileChooser,
  cancelUnshownBrowserViewerChooser,
  showBrowserViewerFileChooser,
  supersedeBrowserViewerChooser
} from './browser-viewer-files'
import { interceptFileChooser } from './guest-file-chooser-interception'

/** Agent or remote input must not raise the OS file dialog, which activates Quirky over the user's work. */
export async function withFileChooserBlocked<T>(
  wc: WebContents,
  run: () => Promise<T>,
  { agent }: { agent: boolean }
): Promise<T> {
  const caller = getActiveRpcCaller()
  const transport = getActiveRpcCallerTransport()
  const viewer =
    !agent &&
    caller?.kind === 'paired-device' &&
    transport?.clientKind === 'runtime' &&
    transport.clientCapabilities?.includes(BROWSER_VIEWER_FILES_CLIENT_CAPABILITY)
      ? browserViewerFileChooser(wc, caller.deviceId)
      : null
  const debuggerLease = acquireElectronDebugger(wc)
  try {
    const chooser = await interceptFileChooser(wc, undefined, { cancel: viewer === null })
    let result: T
    let succeeded = false
    let forwarded = false
    try {
      result = await run()
      succeeded = true
    } finally {
      await chooser.release()
      const opened = chooser.latest
      if (opened) {
        supersedeBrowserViewerChooser(wc)
        if (viewer) {
          forwarded = succeeded && showBrowserViewerFileChooser(viewer, opened)
          if (!forwarded) {
            await runOutsideRemoteCliBrowserScope(() =>
              cancelUnshownBrowserViewerChooser(viewer, opened)
            )
          }
        }
      }
    }
    if (chooser.opened && !forwarded) {
      throw new BrowserError(
        'browser_file_chooser_opened',
        agent
          ? 'The action opened a file picker, which Quirky closed so the system dialog would not take over the screen. To choose files, run `upload --element <ref> --files <paths>` on the file input or the button that opens it.'
          : "This page's file picker can't open from a remote view."
      )
    }
    return result
  } finally {
    debuggerLease.release()
  }
}
