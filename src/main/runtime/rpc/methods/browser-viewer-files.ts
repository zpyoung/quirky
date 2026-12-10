import { BROWSER_VIEWER_FILES_CLIENT_CAPABILITY } from '../../../../shared/browser-runtime-capabilities'
import {
  ViewerFileBegin,
  ViewerFileDropPrepare,
  ViewerFileFinish,
  ViewerFileWrite
} from '../../../../shared/rpc-contract/browser-viewer-file-params'
import { BrowserError } from '../../../browser/browser-error'
import {
  beginBrowserViewerFiles,
  finishBrowserViewerFiles,
  prepareBrowserViewerDrop,
  writeBrowserViewerFile
} from '../../../browser/browser-viewer-files'
import { defineMethod, type RpcContext } from '../core'

function requireDesktopViewer({ caller, clientKind, clientCapabilities }: RpcContext): string {
  if (
    caller?.kind !== 'paired-device' ||
    clientKind !== 'runtime' ||
    !clientCapabilities?.includes(BROWSER_VIEWER_FILES_CLIENT_CAPABILITY)
  ) {
    throw new BrowserError('browser_command_unavailable', 'A paired desktop viewer is required.')
  }
  return caller.deviceId
}

export const BROWSER_VIEWER_FILE_METHODS = [
  defineMethod({
    name: 'browser.dropFiles.prepare',
    permission: 'workspace',
    params: ViewerFileDropPrepare,
    handler: async (params, context) => ({
      ...(await prepareBrowserViewerDrop(requireDesktopViewer(context), params)),
      runtimeId: context.runtime.getRuntimeId()
    })
  }),
  defineMethod({
    name: 'browser.viewerFiles.begin',
    permission: 'workspace',
    params: ViewerFileBegin,
    handler: async (params, context) => {
      await beginBrowserViewerFiles(requireDesktopViewer(context), params)
      return { accepted: true }
    }
  }),
  defineMethod({
    name: 'browser.viewerFiles.write',
    permission: 'workspace',
    params: ViewerFileWrite,
    handler: async (params, context) => {
      await writeBrowserViewerFile(requireDesktopViewer(context), params)
      return { accepted: true }
    }
  }),
  defineMethod({
    name: 'browser.viewerFiles.finish',
    permission: 'workspace',
    params: ViewerFileFinish,
    handler: async (params, context) => {
      await finishBrowserViewerFiles(requireDesktopViewer(context), params)
      return { accepted: true }
    }
  })
]
