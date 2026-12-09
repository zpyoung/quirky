import { randomUUID } from 'node:crypto'
import type { WebFrameMain } from 'electron'
import type { BrowserScreencastPrintResult } from '../../shared/runtime-browser-contracts'
import type { RuntimeFileReadChunkResult } from '../../shared/runtime-file-contracts'
import { BrowserError } from './browser-error'

const PRINT_CHUNK_BYTES = 2 * 1024 * 1024
const PRINT_MAX_BYTES = 256 * 1024 * 1024
const PRINT_HOLD_MS = 5 * 60_000

type PrintViewer = { deviceId: string; emit: (event: BrowserScreencastPrintResult) => void }
type PrintSlot = {
  guestId: number
  deviceId: string
  receivers: ReadonlySet<number>
  event: BrowserScreencastPrintResult
  bytes?: Buffer
  read: boolean
  expiry: NodeJS.Timeout
}

const viewers = new Map<number, Set<PrintViewer>>()
const slots = new Map<string, PrintSlot>()

export function addBrowserPrintViewer(guestId: number, viewer: PrintViewer): () => void {
  const pageViewers = viewers.get(guestId) ?? new Set<PrintViewer>()
  viewers.set(guestId, pageViewers)
  pageViewers.add(viewer)
  for (const slot of slots.values()) {
    if (
      slot.bytes &&
      !slot.read &&
      slot.deviceId === viewer.deviceId &&
      slot.receivers.has(guestId)
    ) {
      viewer.emit(slot.event)
    }
  }
  return () => {
    pageViewers.delete(viewer)
    if (pageViewers.size === 0 && viewers.get(guestId) === pageViewers) {
      viewers.delete(guestId)
    }
  }
}

export function printForBrowserViewer(
  guestId: number,
  frame: Pick<WebFrameMain, 'printToPDF'>,
  deviceId: string,
  title: string,
  receivers: ReadonlySet<number>
): boolean {
  const receiver = (): PrintViewer | undefined => {
    for (const id of receivers) {
      for (const viewer of viewers.get(id) ?? []) {
        if (viewer.deviceId === deviceId) {
          return viewer
        }
      }
    }
    return undefined
  }
  if (!receiver()) {
    return false
  }
  for (const slot of slots.values()) {
    if (slot.guestId === guestId && slot.deviceId === deviceId) {
      return true
    }
  }
  const printId = randomUUID()
  const slot: PrintSlot = {
    guestId,
    deviceId,
    receivers,
    event: { type: 'print', printId, title },
    read: false,
    expiry: setTimeout(() => slots.delete(printId), PRINT_HOLD_MS).unref()
  }
  slots.set(printId, slot)
  const render = async (): Promise<void> => {
    const bytes = await frame.printToPDF({ printBackground: true, preferCSSPageSize: true })
    if (slots.get(printId) !== slot) {
      return
    }
    if (bytes.length > PRINT_MAX_BYTES) {
      forgetPrint(printId)
      return
    }
    slot.bytes = bytes
    receiver()?.emit(slot.event)
  }
  void render().catch((error: unknown) => {
    forgetPrint(printId)
    console.warn('[browser] Could not print a server page for its viewer', error)
  })
  return true
}

export function readBrowserPrintPdf(
  deviceId: string | undefined,
  { printId, offset = 0 }: { printId: string; offset?: number }
): RuntimeFileReadChunkResult {
  const slot = slots.get(printId)
  if (!slot?.bytes || slot.deviceId !== deviceId) {
    throw new BrowserError('browser_error', 'This print is no longer available. Print again.')
  }
  slot.read = true
  const chunk = slot.bytes.subarray(offset, offset + PRINT_CHUNK_BYTES)
  const eof = offset + chunk.length >= slot.bytes.length
  if (eof) {
    forgetPrint(printId)
  } else {
    slot.expiry.refresh()
  }
  return { contentBase64: chunk.toString('base64'), bytesRead: chunk.length, eof }
}

export function releaseBrowserPrintPdf(deviceId: string | undefined, printId: string): boolean {
  const slot = slots.get(printId)
  if (!slot || slot.deviceId !== deviceId) {
    return false
  }
  forgetPrint(printId)
  return true
}

function forgetPrint(printId: string): void {
  const slot = slots.get(printId)
  if (slot) {
    clearTimeout(slot.expiry)
    slots.delete(printId)
  }
}
