import {
  ReadPrintPdf,
  ReleasePrintPdf
} from '../../../../shared/rpc-contract/browser-screencast-params'
import { readBrowserPrintPdf, releaseBrowserPrintPdf } from '../../../browser/browser-print-viewers'
import { defineMethod } from '../core'

export const BROWSER_VIEWER_PRINT_METHODS = [
  defineMethod({
    name: 'browser.readPrintPdf',
    permission: 'workspace',
    params: ReadPrintPdf,
    handler: (params, { clientKind, pairedDeviceId }) =>
      readBrowserPrintPdf(clientKind === 'runtime' ? pairedDeviceId : undefined, params)
  }),
  defineMethod({
    name: 'browser.releasePrintPdf',
    permission: 'workspace',
    params: ReleasePrintPdf,
    handler: ({ printId }, { clientKind, pairedDeviceId }) => ({
      released: releaseBrowserPrintPdf(
        clientKind === 'runtime' ? pairedDeviceId : undefined,
        printId
      )
    })
  })
]
