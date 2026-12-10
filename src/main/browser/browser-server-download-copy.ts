import { open, type FileHandle } from 'node:fs/promises'
import { BROWSER_DOWNLOAD_COPY_IDLE_MS } from '../../shared/browser-download-copy-stream'
import type {
  BrowserServerDownloadCopyArgs,
  BrowserServerDownloadCopyResult
} from '../../shared/browser-server-download-copy'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../shared/electron-remote-runtime-client-capabilities'
import { subscribeRemoteRuntimeRequest } from '../../shared/remote-runtime-client'
import { resolveEnvironment } from '../../shared/runtime-environment-store'
import {
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '../../shared/runtime-environments'
import { withBrowserPaneUiRuntimeRpcSource } from '../../shared/runtime-rpc-feature-interaction-source'
import {
  cleanupLocalTransferPath,
  createSiblingTransferPath,
  promoteDownloadedFileWithoutOverwrite,
  syncAndCloseDownloadFile
} from '../ipc/filesystem/filesystem-download-promotion'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  RUNTIME_MANUALLY_DISCONNECTED_MESSAGE
} from '../ipc/runtime-environments/runtime-environment-manual-disconnect'
import { resolveManagedRuntimeEnvironment } from '../ipc/runtime-environments/runtime-environment-managed-tunnel'
import { getRuntimeEnvironmentRegistryRoot } from '../ipc/runtime-environments/runtime-environment-registry-root'
import { runtimeEnvironmentRevisionFailure } from '../ipc/runtime-environments/runtime-environment-revision-guard'
import { onRuntimeEnvironmentTransportGenerationRetired } from '../ipc/runtime-environments/runtime-environment-transport-generation'
import { callRuntimeEnvironment } from '../ipc/runtime-environments/runtime-environment-transport-routing'
import { browserDownloadDestinationReservations } from './browser-download-destination'
import { receiveBrowserDownloadCopy } from './browser-download-copy-receiver'

const COPY_STREAM = 'browser.downloadCopyStream'
const RELEASE_COPY = 'browser.releaseDownloadCopy'
const RELEASE_TIMEOUT_MS = 10_000

type RunningCopy = {
  ownerId: number
  controller: AbortController
  signal: AbortSignal
  phase: 'receiving' | 'failed' | 'promoting'
  cancelReason?: Error
}
const runningCopies = new Map<string, RunningCopy>()

export async function copyBrowserServerDownloadHere(
  args: BrowserServerDownloadCopyArgs,
  ownerId: number,
  rendererGone: AbortSignal
): Promise<BrowserServerDownloadCopyResult> {
  const {
    environmentId,
    copyId,
    filename,
    expectedEnvironmentPairingRevision,
    expectedEnvironmentRuntimeId
  } = args
  if (runningCopies.has(copyId)) {
    throw new Error('This download is already being copied.')
  }
  const registryRoot = getRuntimeEnvironmentRegistryRoot()
  const controller = new AbortController()
  const retired = new AbortController()
  const stopRetirement = onRuntimeEnvironmentTransportGenerationRetired((retiredEnvironmentId) => {
    if (retiredEnvironmentId === environmentId) {
      stopRetirement()
      retired.abort(new Error('The connection to the server changed. Download it again.'))
    }
  })
  const signal = AbortSignal.any([controller.signal, rendererGone, retired.signal])
  const running: RunningCopy = { ownerId, controller, signal, phase: 'receiving' }
  runningCopies.set(copyId, running)
  const isCancel = (error: unknown): boolean =>
    running.cancelReason !== undefined && error === running.cancelReason
  const params = withBrowserPaneUiRuntimeRpcSource({ copyId })
  const reserved: string[] = []
  const reservePath = async (): Promise<string> => {
    const result = await browserDownloadDestinationReservations.reserveIncoming(filename)
    reserved.push(result.reservationKey)
    return result.savePath
  }
  const assertPairing = (environment: KnownRuntimeEnvironment): void => {
    const failure = runtimeEnvironmentRevisionFailure(
      environment,
      expectedEnvironmentPairingRevision,
      COPY_STREAM,
      expectedEnvironmentRuntimeId
    )
    if (failure && !failure.ok) {
      throw new Error(failure.error.message)
    }
    if (environment.id !== environmentId) {
      throw new Error('The runtime identity changed. Download it again.')
    }
    if (isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
      throw new Error(RUNTIME_MANUALLY_DISCONNECTED_MESSAGE)
    }
  }

  let tempPath: string | null = null
  let file: FileHandle | null = null
  let saved = false
  try {
    signal.throwIfAborted()
    assertPairing(resolveEnvironment(registryRoot, environmentId))
    const destination = await reservePath()
    signal.throwIfAborted()
    const stagingPath = createSiblingTransferPath(destination, 'download')
    file = await open(stagingPath, 'wx')
    tempPath = stagingPath
    const streamFailure = await receiveBrowserDownloadCopy({
      file,
      expectedRuntimeId: expectedEnvironmentRuntimeId,
      signal,
      isCancel,
      onFailure: () => {
        running.phase = 'failed'
      },
      connect: async (callbacks, transportSignal) => {
        const environment = await resolveManagedRuntimeEnvironment(registryRoot, environmentId)
        transportSignal.throwIfAborted()
        assertPairing(environment)
        return subscribeRemoteRuntimeRequest(
          getPreferredPairedRuntimeConnection(environment),
          COPY_STREAM,
          params,
          BROWSER_DOWNLOAD_COPY_IDLE_MS,
          callbacks,
          {
            signal: transportSignal,
            clientCapabilities: ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
          }
        )
      }
    }).then(
      () => null,
      (error: unknown) => ({ error })
    )
    const stagingFile = file
    file = null
    const closeFailure = await (
      streamFailure ? stagingFile.close() : syncAndCloseDownloadFile(stagingFile)
    ).then(
      () => null,
      (error: unknown) => ({ error })
    )
    const failure =
      streamFailure && !isCancel(streamFailure.error)
        ? streamFailure
        : (closeFailure ?? streamFailure)
    if (failure) {
      throw failure.error
    }
    signal.throwIfAborted()
    running.phase = 'promoting'
    const destinationPath = await promoteDownloadedFileWithoutOverwrite(
      stagingPath,
      destination,
      reservePath,
      signal
    )
    saved = true
    return { canceled: false, destinationPath }
  } catch (error) {
    running.phase = 'failed'
    if (isCancel(error)) {
      return { canceled: true }
    }
    throw error
  } finally {
    try {
      await file?.close().catch(() => {})
      if (!saved) {
        await cleanupLocalTransferPath(tempPath)
        if (!retired.signal.aborted && !isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
          void callRuntimeEnvironment(
            registryRoot,
            environmentId,
            RELEASE_COPY,
            params,
            RELEASE_TIMEOUT_MS,
            expectedEnvironmentPairingRevision,
            undefined,
            { expectedEnvironmentRuntimeId }
          ).catch(() => {})
        }
      }
    } finally {
      for (const key of reserved) {
        browserDownloadDestinationReservations.release(key)
      }
      runningCopies.delete(copyId)
      stopRetirement()
    }
  }
}

export function cancelBrowserServerDownloadCopy(copyId: string, ownerId: number): boolean {
  const running = runningCopies.get(copyId)
  if (
    !running ||
    running.ownerId !== ownerId ||
    running.phase !== 'receiving' ||
    running.signal.aborted
  ) {
    return false
  }
  running.cancelReason = new Error('Canceled.')
  running.controller.abort(running.cancelReason)
  return true
}
