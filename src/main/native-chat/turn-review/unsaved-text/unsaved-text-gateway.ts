import { readFile, stat } from 'node:fs/promises'
import { waitForPromiseWithSignal } from '../../../../shared/abort-signal-reason'
import { getDiskBaselineSignature } from '../../../../shared/disk-baseline-signature'
import type { UnsavedTextGateway } from '../../../../shared/turn-changes-review'
import {
  UNSAVED_TEXT_MAX_FILE_BYTES,
  UNSAVED_TEXT_WAIT_MS,
  chunkUnsavedText
} from '../../../../shared/unsaved-text/unsaved-text-protocol'
import type { QuirkyRuntimeService } from '../../../runtime/quirky-runtime'
import { listClientUnsavedEditorReporters } from '../../../workspace-cleanup-client-unsaved-editors'
import { editorSavesUnder } from './editor-save-record'
import {
  unsavedTextExchangeOf,
  type UnsavedTextAnswer,
  type UnsavedTextChannel
} from './unsaved-text-exchange'
import { locateInWorkspace } from './workspace-real-paths'

export type UnsavedTextGatewayDeps = {
  runtime: QuirkyRuntimeService
  /** The folder a workspace covers on this host, or null when unknown. `workspaceId` is the id the
   *  windows' editor tabs carry (a worktree id or folder-workspace key). */
  workspaceRoot: (workspaceId: string) => string | null
}

export type HostUnsavedTextGateway = UnsavedTextGateway & {
  /** Files saved from a Quirky editor in the workspace between two epoch-millisecond times. */
  editorSavesDuring: (workspaceId: string, from: number, to: number) => { name: string }[]
}

type Collected = Awaited<ReturnType<UnsavedTextGateway['collect']>>
type Answered = { channel: UnsavedTextChannel; requestId: string; answer: UnsavedTextAnswer }

export function createUnsavedTextGateway({
  runtime,
  workspaceRoot
}: UnsavedTextGatewayDeps): HostUnsavedTextGateway {
  return {
    editorSavesDuring: (workspaceId, from, to) => {
      const root = workspaceRoot(workspaceId)
      return root === null ? [] : editorSavesUnder(root, from, to)
    },
    collect: async (input, signal) => {
      signal?.throwIfAborted()
      const exchange = unsavedTextExchangeOf(runtime)
      const paths = [...new Set(input.paths)]
      const channels = new Set<UnsavedTextChannel>()
      let silent = false
      for (const reporter of listClientUnsavedEditorReporters(runtime, input.workspaceId)) {
        const listening = exchange.channelsOf(reporter)
        // A window that holds unsaved files and can't be asked could hold any of them.
        silent ||= listening.length === 0
        for (const channel of listening) {
          channels.add(channel)
        }
      }
      const root = channels.size > 0 ? workspaceRoot(input.workspaceId) : null
      if (root === null) {
        return nothingCollected(silent || channels.size > 0 ? paths : [])
      }

      const requested = await locateInWorkspace(root, paths)
      const diskBefore = await diskSignatures(requested)
      signal?.throwIfAborted()

      const answered: Answered[] = []
      const asks = [...channels].map((channel) => {
        const ask = exchange.ask(channel, requested)
        const settled = ask.answer.then((answer) => {
          if (answer) {
            answered.push({ channel, requestId: ask.requestId, answer })
          }
        })
        return { channel, ask, settled }
      })
      let deadline: ReturnType<typeof setTimeout> | undefined
      try {
        await waitForPromiseWithSignal(
          Promise.race([
            Promise.all(asks.map((entry) => entry.settled)),
            new Promise<void>((resolve) => {
              deadline = setTimeout(resolve, UNSAVED_TEXT_WAIT_MS)
            })
          ]),
          signal
        )
      } finally {
        clearTimeout(deadline)
        for (const { channel, ask } of asks) {
          ask.close()
          const answeredInTime = answered.some((entry) => entry.requestId === ask.requestId)
          if (signal?.aborted || !answeredInTime) {
            channel.send({ type: 'released', requestId: ask.requestId, updates: [] })
          }
        }
      }

      silent ||= answered.length < asks.length
      const unreadable = new Set(answered.flatMap(({ answer }) => answer.silentPaths))
      let released = false
      return {
        texts: answered.flatMap(({ channel, answer }) =>
          answer.texts.map(({ path, text }) => ({ clientId: channel.clientId, path, text }))
        ),
        silentPaths: silent ? paths : paths.filter((path) => unreadable.has(path)),
        release: async (updates) => {
          if (released) {
            return
          }
          released = true
          const diskAfter = await diskSignatures(requested)
          for (const { channel, requestId, answer } of answered) {
            const own = updates.filter(
              (update) =>
                update.clientId === channel.clientId &&
                answer.texts.some((entry) => entry.path === update.path)
            )
            own.forEach((update, index) => {
              for (const chunk of chunkUnsavedText(update.text)) {
                channel.send({ type: 'updateText', requestId, index, chunk })
              }
            })
            channel.send({
              type: 'released',
              requestId,
              updates: own.map((update, index) => ({
                index,
                path: update.path,
                expectedSignature: getDiskBaselineSignature(update.expected),
                diskBefore: diskBefore.get(update.path),
                diskAfter: diskAfter.get(update.path)
              }))
            })
          }
        }
      }
    }
  }
}

function nothingCollected(silentPaths: string[]): Collected {
  return { texts: [], silentPaths, release: async () => {} }
}

/** Requested path → signature of the text on disk, for the files a window could have loaded. */
async function diskSignatures(
  requested: ReadonlyMap<string, string>
): Promise<Map<string, string>> {
  const signatures = new Map<string, string>()
  for (const [real, path] of requested) {
    try {
      if ((await stat(real)).size <= UNSAVED_TEXT_MAX_FILE_BYTES) {
        signatures.set(path, getDiskBaselineSignature(await readFile(real, 'utf8')))
      }
    } catch {
      // A missing or unreadable file has no version for a window to move to.
    }
  }
  return signatures
}
