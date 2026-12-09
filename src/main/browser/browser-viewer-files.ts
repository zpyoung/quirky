import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { appendFile } from 'node:fs/promises'
import type { WebContents } from 'electron'
import { decodeBrowserClientFileChannelChunk } from '../../shared/browser-client-file-channel-protocol'
import type { BrowserScreencastResult } from '../../shared/runtime-browser-contracts'
import {
  BROWSER_VIEWER_FILE_TRANSFER_TIMEOUT_MS,
  type BrowserViewerFile
} from '../../shared/browser-viewer-file-transfer'
import type {
  BrowserClientUploadStaging,
  ReservedBrowserUpload
} from './browser-client-upload-staging'
import { BrowserError } from './browser-error'
import {
  deliverBrowserViewerDrop,
  readBrowserViewerDropTarget,
  settleBrowserViewerChooser,
  type BrowserViewerDropTarget
} from './browser-viewer-file-cdp'
import type { OpenedFileChooser } from './guest-file-chooser-interception'

type Viewer = {
  guest: WebContents
  pageId: string
  subscriptionId: string
  deviceId: string
  emit: (event: BrowserScreencastResult) => void
  canTransferFiles: () => boolean
  staging: BrowserClientUploadStaging
  dropGeneration?: number
}
type GuestState = { revision: number; chooser?: Request }
type Document = { viewer: Viewer; state: GuestState; revision: number; url: string }
type Destination =
  | { kind: 'chooser'; opened: OpenedFileChooser }
  | { kind: 'drop'; point: BrowserViewerDropTarget }
type Transfer = {
  files: readonly BrowserViewerFile[]
  reservation: ReservedBrowserUpload
  index: number
  offset: number
}
type Request = {
  id: string
  document: Document
  destination: Destination
  deadline: number
  timer: ReturnType<typeof setTimeout>
  transfer?: Transfer
  operation?: Promise<unknown>
  handedOff?: boolean
}

const viewers = new Map<string, Viewer>()
const guests = new WeakMap<WebContents, GuestState>()
const requests = new Map<string, Request>()

export function addBrowserViewerFiles(viewer: Viewer): () => void {
  const { guest, pageId, staging, subscriptionId } = viewer
  const guestId = guest.id
  if (!guests.has(guest)) {
    const state: GuestState = { revision: 0 }
    guests.set(guest, state)
    const invalidateDocument = (): void => {
      state.revision++
      for (const request of requests.values()) {
        if (request.document.viewer.guest === guest) {
          close(request, true)
        }
      }
    }
    guest.on('did-start-navigation', invalidateDocument)
    guest.on('did-navigate-in-page', invalidateDocument)
    guest.on('render-process-gone', invalidateDocument)
    guest.once('destroyed', () => {
      invalidateDocument()
      void staging.releasePage(pageId, guestId, 'retained').catch(() => undefined)
    })
  }
  viewers.set(subscriptionId, viewer)
  return () => {
    viewers.delete(subscriptionId)
    for (const request of requests.values()) {
      if (request.document.viewer === viewer) {
        close(request, true, true)
      }
    }
  }
}

export function revokeBrowserViewerFilesForPage(pageId: string): void {
  for (const request of requests.values()) {
    if (request.document.viewer.pageId === pageId) {
      close(request, true, true)
    }
  }
}

function available(viewer: Viewer): boolean {
  return (
    viewers.get(viewer.subscriptionId) === viewer &&
    !viewer.guest.isDestroyed() &&
    viewer.canTransferFiles()
  )
}

function documentFor(viewer: Viewer): Document | null {
  const state = guests.get(viewer.guest)
  if (!state || !available(viewer)) {
    return null
  }
  return { viewer, state, revision: state.revision, url: viewer.guest.getURL() }
}

function sameDocument({ viewer, state, revision, url }: Document): boolean {
  return !viewer.guest.isDestroyed() && state.revision === revision && viewer.guest.getURL() === url
}

export function browserViewerFileChooser(guest: WebContents, deviceId: string): Document | null {
  for (const viewer of viewers.values()) {
    if (viewer.guest === guest && viewer.deviceId === deviceId) {
      return documentFor(viewer)
    }
  }
  return null
}

export function supersedeBrowserViewerChooser(guest: WebContents): void {
  const previous = guests.get(guest)?.chooser
  if (previous) {
    close(previous, true)
  }
}

export async function cancelUnshownBrowserViewerChooser(
  document: Document,
  opened: OpenedFileChooser
): Promise<void> {
  await settleBrowserViewerChooser(document.viewer.guest, opened, null, () => {
    if (!sameDocument(document) || document.state.chooser) {
      throw expired()
    }
  }).catch(() => undefined)
}

export function showBrowserViewerFileChooser(
  document: Document,
  opened: OpenedFileChooser
): boolean {
  if (opened.backendNodeId === null || !sameDocument(document) || !available(document.viewer)) {
    return false
  }
  const request = createRequest(document, { kind: 'chooser', opened })
  document.state.chooser = request
  document.viewer.emit({
    type: 'fileChooser',
    request: { requestId: request.id, multiple: opened.multiple }
  })
  return true
}

export async function prepareBrowserViewerDrop(
  deviceId: string,
  params: { subscriptionId: string; page: string; expectUrl: string; x: number; y: number }
): Promise<{ requestId: string }> {
  const viewer = viewers.get(params.subscriptionId)
  if (!viewer || viewer.deviceId !== deviceId || viewer.pageId !== params.page) {
    throw expired()
  }
  const document = documentFor(viewer)
  if (!document || document.url !== params.expectUrl) {
    throw expired()
  }
  const generation = (viewer.dropGeneration ?? 0) + 1
  viewer.dropGeneration = generation
  for (const request of requests.values()) {
    if (request.document.viewer === viewer && request.destination.kind === 'drop') {
      close(request, false)
    }
  }
  const point = await readBrowserViewerDropTarget(viewer.guest, { x: params.x, y: params.y })
  if (viewer.dropGeneration !== generation || !available(viewer) || !sameDocument(document)) {
    throw expired()
  }
  return { requestId: createRequest(document, { kind: 'drop', point }).id }
}

function createRequest(document: Document, destination: Destination): Request {
  const id = randomUUID()
  const timeout = BROWSER_VIEWER_FILE_TRANSFER_TIMEOUT_MS
  const request: Request = {
    id,
    document,
    destination,
    deadline: Date.now() + timeout,
    timer: setTimeout(() => close(request, true, true), timeout).unref()
  }
  requests.set(id, request)
  return request
}

function expired(): BrowserError {
  return new BrowserError('browser_tab_changed', 'The page stopped accepting these files.')
}

function assertCurrent(request: Request): void {
  if (
    requests.get(request.id) !== request ||
    Date.now() >= request.deadline ||
    !available(request.document.viewer) ||
    !sameDocument(request.document)
  ) {
    throw expired()
  }
}

function ownedRequest(deviceId: string, requestId: string): Request {
  const request = requests.get(requestId)
  if (!request || request.document.viewer.deviceId !== deviceId) {
    throw expired()
  }
  assertCurrent(request)
  if (request.operation) {
    throw new BrowserError('invalid_argument', 'A file transfer is still in progress.')
  }
  return request
}

async function runTransfer(request: Request, run: () => Promise<void>): Promise<void> {
  const operation = run()
  request.operation = operation
  try {
    await operation
  } finally {
    request.operation = undefined
  }
}

export async function beginBrowserViewerFiles(
  deviceId: string,
  { requestId, files }: { requestId: string; files: BrowserViewerFile[] }
): Promise<void> {
  const request = ownedRequest(deviceId, requestId)
  const { destination } = request
  if (
    request.transfer ||
    (destination.kind === 'chooser' && !destination.opened.multiple && files.length > 1)
  ) {
    throw new BrowserError('invalid_argument', 'The file picker cannot accept this selection.')
  }
  const { guest, pageId, staging } = request.document.viewer
  await runTransfer(request, async () => {
    const reservation = await staging
      .reserve(
        { browserPageId: pageId, pageHostGeneration: guest.id, files },
        (file) => file.filename,
        (file) => file.byteLength
      )
      .catch(() => {
        throw new BrowserError('browser_error', 'The runtime could not stage these files.')
      })
    request.transfer = { files, reservation, index: 0, offset: 0 }
    assertCurrent(request)
  })
}

export async function writeBrowserViewerFile(
  deviceId: string,
  params: { requestId: string; fileIndex: number; offset: number; contentBase64: string }
): Promise<void> {
  const request = ownedRequest(deviceId, params.requestId)
  const transfer = request.transfer
  if (!transfer || transfer.index !== params.fileIndex || transfer.offset !== params.offset) {
    throw new BrowserError('invalid_argument', 'The file upload arrived out of order.')
  }
  const file = transfer.files[transfer.index]
  if (!file) {
    throw new BrowserError('invalid_argument', 'The file upload is already complete.')
  }
  const bytes = decodeBrowserClientFileChannelChunk(params.contentBase64)
  const nextOffset = transfer.offset + bytes.byteLength
  if (nextOffset > file.byteLength || (bytes.byteLength === 0 && file.byteLength !== 0)) {
    throw new BrowserError(
      'invalid_argument',
      'The file upload did not match the selected file size.'
    )
  }
  const flag =
    constants.O_WRONLY |
    constants.O_NOFOLLOW |
    (transfer.offset === 0 ? constants.O_CREAT | constants.O_EXCL : constants.O_APPEND)
  await runTransfer(request, async () => {
    await appendFile(transfer.reservation.localFilePaths[transfer.index], bytes, {
      flag,
      mode: 0o600
    }).catch(() => {
      throw new BrowserError('browser_error', 'The runtime could not write the staged file.')
    })
    assertCurrent(request)
    if (nextOffset === file.byteLength) {
      transfer.index++
      transfer.offset = 0
    } else {
      transfer.offset = nextOffset
    }
  })
}

export async function finishBrowserViewerFiles(
  deviceId: string,
  { requestId, accept }: { requestId: string; accept: boolean }
): Promise<void> {
  const request = ownedRequest(deviceId, requestId)
  const { destination, transfer } = request
  const { guest } = request.document.viewer
  const check = () => assertCurrent(request)
  let finished = false
  try {
    await runTransfer(request, async () => {
      if (!accept) {
        if (destination.kind === 'chooser') {
          await settleBrowserViewerChooser(guest, destination.opened, null, check)
        }
        return
      }
      if (!transfer || transfer.index !== transfer.files.length) {
        throw new BrowserError(
          'invalid_argument',
          'The selected files have not finished uploading.'
        )
      }
      await transfer.reservation.retain().catch(() => {
        throw new BrowserError('browser_error', 'The runtime could not finish staging these files.')
      })
      check()
      const files = transfer.reservation.localFilePaths
      const handOff = (): void => {
        request.handedOff = true
      }
      if (destination.kind === 'chooser') {
        await settleBrowserViewerChooser(guest, destination.opened, files, check, handOff)
      } else {
        await deliverBrowserViewerDrop(guest, destination.point, files, check, handOff)
      }
    })
    finished = true
  } finally {
    close(request, false, !finished)
  }
}

function close(request: Request, notify: boolean, cancelChooser = false): void {
  if (requests.get(request.id) !== request) {
    return
  }
  requests.delete(request.id)
  clearTimeout(request.timer)
  const { document, destination } = request
  const { guest, emit, staging } = document.viewer
  if (document.state.chooser === request) {
    document.state.chooser = undefined
  }
  if (destination.kind === 'chooser') {
    if (notify) {
      emit({ type: 'fileChooserClosed', requestId: request.id })
    }
    if (cancelChooser && sameDocument(document) && !request.handedOff) {
      void settleBrowserViewerChooser(guest, destination.opened, null, () => {
        if (!sameDocument(document) || document.state.chooser) {
          throw expired()
        }
      }).catch(() => undefined)
    }
  }
  const cleanup = async (): Promise<void> => {
    if (request.transfer && !request.handedOff) {
      await staging.release(request.transfer.reservation.stagingId)
    }
  }
  void (request.operation ? request.operation.then(cleanup, cleanup) : cleanup()).catch(
    () => undefined
  )
}
