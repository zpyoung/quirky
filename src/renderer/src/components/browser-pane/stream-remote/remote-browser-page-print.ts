import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/lib/ipc-error'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { streamDownloadedFile } from '@/runtime/runtime-file-read-client'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { BrowserScreencastPrintResult } from '../../../../../shared/runtime-browser-contracts'
import type { RuntimeFileReadChunkResult } from '../../../../../shared/runtime-file-contracts'

const HANDLED_PRINT_IDS_KEPT = 64
const handledPrintIds = new Set<string>()

export async function saveRemoteBrowserPagePrint(
  target: RuntimeClientTarget,
  { printId, title }: BrowserScreencastPrintResult,
  expectedEnvironmentPairingRevision: number | undefined,
  expectedEnvironmentRuntimeId: string
): Promise<void> {
  if (handledPrintIds.has(printId)) {
    return
  }
  handledPrintIds.add(printId)
  for (const oldest of handledPrintIds) {
    if (handledPrintIds.size <= HANDLED_PRINT_IDS_KEPT) {
      break
    }
    handledPrintIds.delete(oldest)
  }
  const options = {
    suppressFeatureInteraction: true,
    expectedEnvironmentPairingRevision,
    expectedEnvironmentRuntimeId
  }
  const release = (): void => {
    void callRuntimeRpc(target, 'browser.releasePrintPdf', { printId }, options).catch(() => {})
  }
  try {
    const saved = await streamDownloadedFile(
      `${title.trim().slice(0, 120) || 'page'}.pdf`,
      (offset) =>
        callRuntimeRpc<RuntimeFileReadChunkResult>(
          target,
          'browser.readPrintPdf',
          { printId, offset },
          {
            ...options,
            timeoutMs: 60_000
          }
        )
    )
    if (saved.canceled) {
      release()
      return
    }
    toast.success(
      translate('browser.serverPage.print.saved', 'Saved PDF to {{path}}', {
        path: saved.destinationPath
      }),
      {
        action: {
          label: translate('browser.serverPage.print.open', 'Open PDF'),
          onClick: () => {
            const failed = (): void => {
              toast.error(
                translate('browser.serverPage.print.openFailed', 'Couldn’t open the saved PDF')
              )
            }
            void window.api.shell
              .openFilePath(saved.destinationPath, LOCAL_EXECUTION_HOST_ID)
              .then((opened) => {
                if (!opened) {
                  failed()
                }
              }, failed)
          }
        }
      }
    )
  } catch (error) {
    release()
    toast.error(translate('browser.serverPage.print.failed', 'Couldn’t save the page as a PDF'), {
      description: extractIpcErrorMessage(error, String(error))
    })
  }
}
