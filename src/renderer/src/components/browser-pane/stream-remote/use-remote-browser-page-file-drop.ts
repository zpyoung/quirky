import { useState, type DragEventHandler, type RefObject } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { getRuntimeEnvironmentRevision } from '@/runtime/runtime-environment-revision'
import { createOsFileDropSequence, useOsFileDropOwner } from '@/hooks/use-os-file-drop-owner'
import { getNativeFileDropRejectionMessage } from '@/lib/native-file-drop-rejection-message'
import {
  getWorkspaceFileDragRejectionMessage,
  hasWorkspaceFileDragType,
  readWorkspaceFileDragPaths,
  readWorkspaceFileDragSource
} from '@/lib/workspace-file-drag'
import { convertBrowserPageToWorkspaceDoc } from '@/lib/file-preview'
import { resolveWorkspaceDocAddressTarget } from '@/lib/workspace-doc-address-input'
import { REMOTE_FILE_BROWSER_UNSUPPORTED_MESSAGE } from '@/lib/workspace-file-browser-open-target'
import { BROWSER_VIEWER_FILES_RUNTIME_CAPABILITY } from '../../../../../shared/browser-runtime-capabilities'
import type { RemoteBrowserRuntimeTarget } from './remote-browser-page-input-model'
import type { RemoteBrowserStreamLifecycle } from './remote-browser-stream-lifecycle'
import {
  finishRemoteBrowserFiles,
  reportRemoteBrowserFileFailure,
  supportsLocalStreamedBrowserFiles,
  uploadRemoteBrowserFiles,
  type RemoteBrowserFileRequest
} from './remote-browser-viewer-files'

type DropCapture = {
  ticket: Promise<{ ok: true; request: RemoteBrowserFileRequest } | { ok: false; error: unknown }>
  isCurrent: () => boolean
}

export function useRemoteBrowserPageFileDrop({
  remoteViewportRef,
  runtimeEnvironmentId,
  browserPageId,
  pageUrl,
  subscriptionId,
  canDropFiles,
  runtimeTarget,
  lifecycle,
  getRemoteImagePoint
}: {
  remoteViewportRef: RefObject<HTMLDivElement | null>
  runtimeEnvironmentId: string
  browserPageId: string
  pageUrl: string
  subscriptionId?: string
  canDropFiles: boolean
  runtimeTarget: () => RemoteBrowserRuntimeTarget | null
  lifecycle: RemoteBrowserStreamLifecycle
  getRemoteImagePoint: (event: {
    clientX: number
    clientY: number
  }) => { x: number; y: number } | null
}): {
  attachFileDrop: (root: HTMLDivElement | null) => void
  onWorkspaceFileDragOver: DragEventHandler<HTMLDivElement>
  onWorkspaceFileDrop: DragEventHandler<HTMLDivElement>
} {
  const [sequence] = useState(createOsFileDropSequence)
  const capableRuntimeId = useAppStore((state) => {
    const status = state.runtimeStatusByEnvironmentId.get(runtimeEnvironmentId)?.status
    return status?.capabilities?.includes(BROWSER_VIEWER_FILES_RUNTIME_CAPABILITY)
      ? status.runtimeId
      : null
  })
  const attachFileDrop = useOsFileDropOwner<DropCapture | null>(remoteViewportRef, {
    consumer: 'agent',
    sequence,
    canAccept: (event) =>
      Boolean(capableRuntimeId) &&
      canDropFiles &&
      Boolean(subscriptionId) &&
      supportsLocalStreamedBrowserFiles() &&
      getRemoteImagePoint(event) !== null,
    captureDestination: (event) => {
      const target = runtimeTarget()
      const page = lifecycle.tokens.remotePage
      const point = getRemoteImagePoint(event)
      const token = page ? lifecycle.tokens.createOperationToken(page) : null
      if (!target || !point || !page || !subscriptionId || !token || !capableRuntimeId) {
        return null
      }
      const pairingRevision = getRuntimeEnvironmentRevision(target.environmentId)
      const ticket = callRuntimeRpc<{ requestId: string; runtimeId: string }>(
        target,
        'browser.dropFiles.prepare',
        { page, subscriptionId, expectUrl: pageUrl, ...point },
        {
          timeoutMs: 15_000,
          suppressFeatureInteraction: true,
          expectedEnvironmentPairingRevision: pairingRevision,
          expectedEnvironmentRuntimeId: capableRuntimeId
        }
      ).then(
        (ready) => ({ ok: true as const, request: { target, pairingRevision, ...ready } }),
        (error: unknown) => ({ ok: false as const, error })
      )
      return { ticket, isCurrent: () => lifecycle.tokens.isCurrent(token) }
    },
    isDestinationLive: ({ destination }) => destination?.isCurrent() === true,
    onDrop: async (prepared, { destination }) => {
      for (const failure of prepared.failures) {
        const message = getNativeFileDropRejectionMessage(failure)
        toast.error(message.title, { description: message.description })
      }
      if (!destination) {
        return
      }
      const ready = await destination.ticket
      if (!ready.ok) {
        if (destination.isCurrent() && prepared.paths.length > 0) {
          reportRemoteBrowserFileFailure(ready.error)
        }
        return
      }
      const { request } = ready
      try {
        const readyToDrop =
          destination.isCurrent() &&
          (await uploadRemoteBrowserFiles(callRuntimeRpc, request, prepared.paths, () => {
            if (!destination.isCurrent()) {
              throw new Error('The browser page changed before the files arrived.')
            }
          }))
        if (readyToDrop) {
          await finishRemoteBrowserFiles(callRuntimeRpc, request, true)
        } else {
          await finishRemoteBrowserFiles(callRuntimeRpc, request, false).catch(() => undefined)
        }
      } catch (error) {
        void finishRemoteBrowserFiles(callRuntimeRpc, request, false).catch(() => undefined)
        if (destination.isCurrent()) {
          reportRemoteBrowserFileFailure(error)
        }
      }
    }
  })

  return {
    attachFileDrop,
    onWorkspaceFileDragOver: (event) => {
      if (hasWorkspaceFileDragType(event.dataTransfer)) {
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = 'copy'
      }
    },
    onWorkspaceFileDrop: (event) => {
      if (!hasWorkspaceFileDragType(event.dataTransfer)) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (!event.nativeEvent.isTrusted) {
        return
      }
      const drag = readWorkspaceFileDragPaths(event.dataTransfer, { maxPaths: 1 })
      if (drag.status === 'rejected') {
        toast.error(getWorkspaceFileDragRejectionMessage(drag.reason))
        return
      }
      const filePath = drag.paths[0]
      const source = readWorkspaceFileDragSource(event.dataTransfer)
      if (!filePath || !source || source.executionHostId === 'local') {
        return
      }
      const doc = resolveWorkspaceDocAddressTarget(
        useAppStore.getState(),
        source.workspaceId,
        filePath
      )
      if (doc.status === 'workspace-doc') {
        convertBrowserPageToWorkspaceDoc(browserPageId, doc.docLocation)
      } else {
        toast.error(
          doc.status === 'unsupported' ? doc.message : REMOTE_FILE_BROWSER_UNSUPPORTED_MESSAGE
        )
      }
    }
  }
}
