import { BrowserDownloadCopyToken } from '../../../../shared/rpc-contract/browser-screencast-params'
import {
  claimBrowserDownloadCopy,
  releaseBrowserDownloadCopy
} from '../../../browser/browser-download-copy-offers'
import { streamBrowserDownloadCopy } from '../../../browser/browser-download-copy-producer'
import { BrowserError } from '../../../browser/browser-error'
import { defineMethod, defineStreamingMethod } from '../core'

export const BROWSER_VIEWER_DOWNLOAD_METHODS = [
  defineStreamingMethod({
    name: 'browser.downloadCopyStream',
    permission: 'workspace',
    params: BrowserDownloadCopyToken,
    handler: async (
      { copyId },
      {
        clientKind,
        pairedDeviceId,
        connectionId,
        sendBinary,
        registerBinaryMessageHandler,
        signal
      },
      emit
    ) => {
      if (
        clientKind !== 'runtime' ||
        !pairedDeviceId ||
        !connectionId ||
        !sendBinary ||
        !registerBinaryMessageHandler
      ) {
        throw new BrowserError('browser_error', 'An authenticated binary connection is required.')
      }
      signal?.throwIfAborted()
      const source = await claimBrowserDownloadCopy(pairedDeviceId, copyId)
      try {
        await streamBrowserDownloadCopy(source, {
          emit,
          sendBinary,
          registerBinaryMessageHandler,
          signal
        })
      } finally {
        await source.handle.close().catch(() => {})
      }
    }
  }),
  defineMethod({
    name: 'browser.releaseDownloadCopy',
    permission: 'workspace',
    params: BrowserDownloadCopyToken,
    handler: ({ copyId }, { clientKind, pairedDeviceId }) => ({
      released: releaseBrowserDownloadCopy(
        clientKind === 'runtime' ? pairedDeviceId : undefined,
        copyId
      )
    })
  })
]
