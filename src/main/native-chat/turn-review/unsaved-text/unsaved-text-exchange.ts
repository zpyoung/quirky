import { randomUUID } from 'node:crypto'
import {
  UNSAVED_TEXT_MAX_ENTRIES,
  UNSAVED_TEXT_MAX_FILE_BYTES,
  type UnsavedTextAnswerResult,
  type UnsavedTextEvent,
  type UnsavedTextOpenFilesResult
} from '../../../../shared/unsaved-text/unsaved-text-protocol'
import type { QuirkyRuntimeService } from '../../../runtime/quirky-runtime'
import { foldersMayOverlap } from './overlapping-workspaces'
import { realLocation } from './workspace-real-paths'

export type UnsavedTextClient = {
  connectionId: string
  reporterId: string
  pairedDeviceId?: string
}

/** One window listening for requests. */
export type UnsavedTextChannel = UnsavedTextClient & {
  clientId: string
  send: (event: UnsavedTextEvent) => void
}

export type UnsavedTextAnswer = {
  texts: { path: string; text: string }[]
  silentPaths: string[]
  /** No file of the workspace may change, asked for or not. */
  allUnavailable: boolean
}

export type UnsavedTextAsk = {
  requestId: string
  /** Null when the window went away first. */
  answer: Promise<UnsavedTextAnswer | null>
  /** Refuses whatever arrives from now on. */
  close: () => void
}

export type UnsavedTextAnswerPart = {
  texts: readonly { path: string; entry: number; chunk: string }[]
  unavailable: readonly string[]
  allUnavailable?: boolean
  done: boolean
}

type Entry = { path: string; chunks: string[]; units: number }

type Pending = {
  channel: UnsavedTextChannel
  /** Real folder of the workspace asked about. */
  root: string
  /** Real location → requested path. */
  requested: ReadonlyMap<string, string>
  paths: ReadonlySet<string>
  entries: Map<string, Entry>
  silent: Set<string>
  allUnavailable: boolean
  settle: (answer: UnsavedTextAnswer | null) => void
}

// Paired windows may stream and call over different sockets, so their device stands in for one.
function isSameClient(a: UnsavedTextClient, b: UnsavedTextClient): boolean {
  return (
    a.reporterId === b.reporterId &&
    (a.connectionId === b.connectionId ||
      (a.pairedDeviceId !== undefined && a.pairedDeviceId === b.pairedDeviceId))
  )
}

/** The listening windows of one host and the requests each still owes an answer to. */
class UnsavedTextExchange {
  private readonly channels = new Set<UnsavedTextChannel>()
  private readonly pending = new Map<string, Pending>()

  connect(client: UnsavedTextClient, send: UnsavedTextChannel['send']): () => void {
    const channel = { ...client, clientId: randomUUID(), send }
    this.channels.add(channel)
    return () => {
      this.channels.delete(channel)
      for (const [requestId, pending] of this.pending) {
        if (pending.channel === channel) {
          this.pending.delete(requestId)
          pending.settle(null)
        }
      }
    }
  }

  channelsOf(client: UnsavedTextClient): UnsavedTextChannel[] {
    const matching = [...this.channels].filter((channel) => isSameClient(channel, client))
    const sameSocket = matching.filter((channel) => channel.connectionId === client.connectionId)
    return sameSocket.length > 0 ? sameSocket : matching
  }

  ask(
    channel: UnsavedTextChannel,
    workspaceId: string,
    root: string,
    requested: ReadonlyMap<string, string>
  ): UnsavedTextAsk {
    const requestId = randomUUID()
    let settle: Pending['settle'] = () => {}
    const answer = new Promise<UnsavedTextAnswer | null>((resolve) => {
      settle = resolve
    })
    this.pending.set(requestId, {
      channel,
      root,
      requested,
      paths: new Set(requested.values()),
      entries: new Map(),
      silent: new Set(),
      allUnavailable: false,
      settle
    })
    channel.send({ type: 'requested', requestId, workspaceId })
    return { requestId, answer, close: () => this.pending.delete(requestId) }
  }

  async openFiles(
    client: UnsavedTextClient,
    requestId: string,
    openPaths: readonly string[],
    folders: readonly string[] = []
  ): Promise<UnsavedTextOpenFilesResult> {
    const pending = this.pendingFor(client, requestId)
    if (!pending) {
      return { accepted: false, files: [] }
    }
    const files: UnsavedTextOpenFilesResult['files'] = []
    for (const openPath of openPaths) {
      const real = await realLocation(openPath)
      const path = real === null ? undefined : pending.requested.get(real)
      if (path !== undefined) {
        files.push({ openPath, path })
      }
    }
    const overlapping: string[] = []
    for (const folder of folders) {
      if (foldersMayOverlap(await realLocation(folder), pending.root)) {
        overlapping.push(folder)
      }
    }
    return { accepted: true, files, overlapping }
  }

  answer(
    client: UnsavedTextClient,
    requestId: string,
    part: UnsavedTextAnswerPart
  ): UnsavedTextAnswerResult {
    const pending = this.pendingFor(client, requestId)
    if (!pending) {
      return { accepted: false }
    }
    for (const { path, entry, chunk } of part.texts) {
      if (pending.paths.has(path)) {
        appendChunk(pending, `${entry}\0${path}`, path, chunk)
      }
    }
    for (const path of part.unavailable) {
      if (pending.paths.has(path)) {
        pending.silent.add(path)
      }
    }
    pending.allUnavailable ||= part.allUnavailable === true
    if (part.done) {
      this.pending.delete(requestId)
      pending.settle(assembleAnswer(pending))
    }
    return { accepted: true }
  }

  private pendingFor(client: UnsavedTextClient, requestId: string): Pending | undefined {
    const pending = this.pending.get(requestId)
    return pending && isSameClient(pending.channel, client) ? pending : undefined
  }
}

function appendChunk(pending: Pending, key: string, path: string, chunk: string): void {
  if (pending.silent.has(path)) {
    return
  }
  const entry = pending.entries.get(key) ?? { path, chunks: [], units: 0 }
  entry.chunks.push(chunk)
  entry.units += chunk.length
  // Text is never fewer UTF-8 bytes than UTF-16 units, so this stops buffering early.
  if (
    entry.units > UNSAVED_TEXT_MAX_FILE_BYTES ||
    (!pending.entries.has(key) && pending.entries.size >= UNSAVED_TEXT_MAX_ENTRIES)
  ) {
    pending.silent.add(path)
    pending.entries.delete(key)
    return
  }
  pending.entries.set(key, entry)
}

function assembleAnswer(pending: Pending): UnsavedTextAnswer {
  const texts: UnsavedTextAnswer['texts'] = []
  for (const { path, chunks } of pending.entries.values()) {
    const text = chunks.join('')
    if (Buffer.byteLength(text, 'utf8') > UNSAVED_TEXT_MAX_FILE_BYTES) {
      pending.silent.add(path)
    } else {
      texts.push({ path, text })
    }
  }
  return {
    texts: texts.filter((entry) => !pending.silent.has(entry.path)),
    silentPaths: [...pending.silent],
    allUnavailable: pending.allUnavailable
  }
}

const exchanges = new WeakMap<QuirkyRuntimeService, UnsavedTextExchange>()

export function unsavedTextExchangeOf(runtime: QuirkyRuntimeService): UnsavedTextExchange {
  let exchange = exchanges.get(runtime)
  if (!exchange) {
    exchange = new UnsavedTextExchange()
    exchanges.set(runtime, exchange)
  }
  return exchange
}
