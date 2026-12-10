import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { Platform } from 'react-native'
import { Directory, File as FsFile, Paths } from 'expo-file-system'
import { useFocusEffect } from 'expo-router'
import { handOffFile, presentPdf } from '../../modules/quirky-mobile-web-shell/src'
import { getRuntimePathBasename } from '../../../src/shared/cross-platform-path'
import { mobileFileMediaMime, PDF_MIME_TYPE } from '../files/mobile-file-media'
import {
  downloadMobileFileMedia,
  MobileMediaHostOutdatedError,
  type MobileMediaSink
} from '../files/mobile-file-media-download'
import {
  fileHandoffParamsSchema,
  type BridgeFileHandoffParams,
  pdfViewParamsSchema,
  type BridgePdfOpenParams
} from '../mobile-web-shell/bridge/bridge-native-verbs'
import { BridgeNativeVerbRefusedError } from '../mobile-web-shell/bridge-host-errors'
import { scopeRpcClientToExecutionHost } from '../transport/execution-host-scoped-rpc-client'
import { useHostClient } from '../transport/host-client-hooks'
import { discardUnreturnedMediaFile } from './native-media-device'
import type { RpcClient } from '../transport/rpc-client'

function pdfFileSink(file: FsFile): MobileMediaSink {
  file.create({ overwrite: true })
  const handle = file.open()
  return {
    append: (bytes) => handle.writeBytes(bytes),
    finish: () => {
      handle.close()
      return Platform.OS === 'android' ? file.contentUri : file.uri
    },
    dispose: () => {
      handle.close()
      discardUnreturnedMediaFile(file)
    }
  }
}

// An external viewer may still read the last PDF, so earlier ones are cleared only when the next starts.
// Each open gets its own folder so an aborted download's cleanup cannot delete its replacement.
export function createNativePdfViewer(
  readClient: () => RpcClient | null,
  mode: 'pdf' | 'handoff' = 'pdf'
) {
  let current: AbortController | null = null
  const open = async (
    request: BridgePdfOpenParams | BridgeFileHandoffParams
  ): Promise<Record<string, never>> => {
    const { worktreeId, relativePath, executionHost } = request
    const handoff = 'action' in request
    const sharing = handoff && request.action === 'share'
    const mimeType = handoff
      ? (mobileFileMediaMime(relativePath) ?? 'application/octet-stream')
      : PDF_MIME_TYPE
    const client = readClient()
    if (!client) {
      throw new Error('No desktop connection to download this file.')
    }
    const generation = client.getGeneration?.() ?? 0
    current?.abort()
    const controller = new AbortController()
    current = controller
    const root = new Directory(Paths.cache, mode === 'pdf' ? 'quirky-pdf' : 'quirky-file-handoff')
    if (root.exists) {
      if (mode === 'pdf') {
        root.delete()
      } else {
        // A share target can still be reading the previous completed download.
        const staged = root.list().sort((a, b) => b.name.localeCompare(a.name))
        for (const old of staged.slice(1)) {
          old.delete()
        }
      }
    }
    const folder = new Directory(root, `${Date.now()}-${Math.random().toString(36).slice(2)}`)
    folder.create({ intermediates: true })
    const uri = await downloadMobileFileMedia(
      executionHost ? scopeRpcClientToExecutionHost(client, executionHost) : client,
      { worktreeId, relativePath, mimeType },
      pdfFileSink(new FsFile(folder, getRuntimePathBasename(relativePath))),
      controller.signal,
      () => {},
      sharing
    ).catch((error: unknown) => {
      throw error instanceof MobileMediaHostOutdatedError
        ? new BridgeNativeVerbRefusedError('native_pdf_host_outdated', error.message)
        : error
    })
    if (
      controller.signal.aborted ||
      readClient() !== client ||
      (client.getGeneration?.() ?? 0) !== generation
    ) {
      throw new Error(
        mode === 'pdf' ? 'the PDF open was cancelled' : 'The file request was cancelled.'
      )
    }
    if (handoff) {
      await handOffFile(uri, mimeType, sharing)
    } else {
      await presentPdf(uri)
    }
    return {}
  }
  return {
    serve: async (params: unknown): Promise<Record<string, never>> => {
      const request =
        mode === 'pdf' ? pdfViewParamsSchema.parse(params) : fileHandoffParamsSchema.parse(params)
      if (request.action !== 'cancel') {
        const { action, ...target } = request
        return open(mode === 'pdf' ? target : { ...target, action })
      }
      current?.abort()
      return {}
    },
    dispose: () => current?.abort()
  }
}

// A replaced, closed or covered shell must not have a viewer pop up over whatever screen comes next.
export function useNativePdfViewer(
  hostId: string,
  sessionId: string | null,
  mode: 'pdf' | 'handoff' = 'pdf'
): (params: unknown) => Promise<unknown> {
  const { client } = useHostClient(hostId)
  const clientRef = useRef(client)
  useLayoutEffect(() => {
    clientRef.current = client
  }, [client])
  const viewer = useMemo(
    () => createNativePdfViewer(() => clientRef.current, mode),
    [mode, sessionId]
  )
  useFocusEffect(useCallback(() => () => viewer.dispose(), [viewer]))
  return viewer.serve
}
