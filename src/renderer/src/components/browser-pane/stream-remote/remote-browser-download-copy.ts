import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/lib/ipc-error'
import { isWebClientLocation } from '@/lib/web-client-location'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host'
import type {
  BrowserServerDownloadCopyArgs,
  BrowserServerDownloadCopyResult
} from '../../../../../shared/browser-server-download-copy'

const OFFER_TOAST_MS = 10_000
const OFFER_ACTION_MS = 100_000

type CopyOffer = BrowserServerDownloadCopyArgs & { toastId: string; savedOnServer: string }

export function supportsRemoteBrowserDownloadCopies(): boolean {
  return (
    typeof window !== 'undefined' &&
    !isWebClientLocation() &&
    typeof window.api?.browser?.copyServerDownload === 'function' &&
    typeof window.api.browser.cancelServerDownloadCopy === 'function'
  )
}

export function offerRemoteBrowserDownloadCopy(offer: CopyOffer): boolean {
  const copy = window.api?.browser?.copyServerDownload
  const cancel = window.api?.browser?.cancelServerDownloadCopy
  if (isWebClientLocation() || !copy || !cancel) {
    return false
  }
  const {
    toastId,
    savedOnServer,
    copyId,
    environmentId,
    expectedEnvironmentPairingRevision,
    expectedEnvironmentRuntimeId
  } = offer
  let tookOffer = false
  const settle = (): boolean => {
    if (tookOffer) {
      return false
    }
    tookOffer = true
    clearTimeout(expiry)
    return true
  }
  const release = (): boolean => {
    if (!settle()) {
      return false
    }
    void callRuntimeRpc(
      { kind: 'environment', environmentId },
      'browser.releaseDownloadCopy',
      { copyId },
      {
        suppressFeatureInteraction: true,
        expectedEnvironmentPairingRevision,
        expectedEnvironmentRuntimeId
      }
    ).catch(() => {})
    return true
  }
  const expiry = setTimeout(() => {
    if (release()) {
      toast.success(savedOnServer, { ...clearToastOptions(toastId), duration: OFFER_TOAST_MS })
    }
  }, OFFER_ACTION_MS)
  toast.success(savedOnServer, {
    id: toastId,
    duration: OFFER_TOAST_MS,
    action: {
      label: translate('browser.serverPage.download.saveHere', 'Save to this computer'),
      onClick: (event) => {
        event.preventDefault()
        if (settle()) {
          void copyHere(offer, copy, cancel)
        }
      }
    },
    onDismiss: release,
    onAutoClose: release
  })
  return true
}

async function copyHere(
  { toastId, savedOnServer, ...request }: CopyOffer,
  copy: (args: BrowserServerDownloadCopyArgs) => Promise<BrowserServerDownloadCopyResult>,
  cancel: (args: { copyId: string }) => Promise<boolean>
): Promise<void> {
  const { filename, copyId } = request
  const toastOptions = clearToastOptions(toastId)
  toast.loading(
    translate('browser.serverPage.download.copying', 'Downloading {{filename}} to this computer…', {
      filename
    }),
    {
      ...toastOptions,
      closeButton: false,
      action: {
        label: translate('browser.serverPage.download.cancelCopy', 'Cancel'),
        onClick: (event) => {
          event.preventDefault()
          void cancel({ copyId }).catch(() => {})
        }
      }
    }
  )
  try {
    const result = await copy(request)
    if (result.canceled) {
      toast.success(savedOnServer, { ...toastOptions, duration: OFFER_TOAST_MS })
      return
    }
    toast.success(
      translate('browser.serverPage.download.copied', 'Saved to {{path}}', {
        path: result.destinationPath
      }),
      {
        ...toastOptions,
        action: {
          label: translate('browser.serverPage.download.showInFinder', 'Show in Finder'),
          onClick: () => {
            void window.api.shell.openInFileManager(result.destinationPath, LOCAL_EXECUTION_HOST_ID)
          }
        }
      }
    )
  } catch (error) {
    toast.error(
      translate(
        'browser.serverPage.download.copyFailed',
        'Couldn’t save {{filename}} to this computer.',
        { filename }
      ),
      {
        ...toastOptions,
        description: extractIpcErrorMessage(error, String(error))
      }
    )
  }
}

function clearToastOptions(id: string) {
  return {
    id,
    action: undefined,
    description: undefined,
    duration: undefined,
    closeButton: undefined,
    onDismiss: undefined,
    onAutoClose: undefined
  }
}
