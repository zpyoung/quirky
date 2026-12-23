import { getDiskBaselineSignature } from '../../../../shared/disk-baseline-signature'
import type { UnsavedTextGateway } from '../../../../shared/turn-changes-review'
import {
  UNSAVED_TEXT_WAIT_MS,
  chunkUnsavedText
} from '../../../../shared/unsaved-text/unsaved-text-protocol'
import type { QuirkyRuntimeService } from '../../../runtime/quirky-runtime'
import { listClientUnsavedEditorReporters } from '../../../workspace-cleanup-client-unsaved-editors'
import { startCollectDeadline, type CollectDeadline } from './collect-deadline'
import { editorSavesUnder } from './editor-save-record'
import { fileStillHolds } from './file-version-signature'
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
type RevertWrite = Parameters<Collected['release']>[1][number]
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

      const deadline = startCollectDeadline(UNSAVED_TEXT_WAIT_MS, signal)
      try {
        const { located, refused } = await locateInWorkspace(root, paths, deadline.settle)
        if (deadline.passed()) {
          return nothingCollected(paths)
        }
        const asked = { workspaceId: input.workspaceId, located }
        const answered = await askWindows(exchange, channels, asked, deadline, signal)
        silent ||= answered.length < channels.size
        const inCombinedDiff = answered.some(({ answer }) => answer.allUnavailable)
        const leftAlone = new Set([
          ...refused,
          ...answered.flatMap(({ answer }) => answer.silentPaths)
        ])
        return {
          texts: answered.flatMap(({ channel, answer }) =>
            answer.texts.map(({ path, text }) => ({ clientId: channel.clientId, path, text }))
          ),
          silentPaths: inCombinedDiff
            ? []
            : silent
              ? paths
              : paths.filter((path) => leftAlone.has(path)),
          combinedDiffPaths: inCombinedDiff ? paths : [],
          release: releaseOnce(located, answered)
        }
      } finally {
        deadline.clear()
      }
    }
  }
}

/** The windows that answered in time. The rest are let go at once. */
async function askWindows(
  exchange: ReturnType<typeof unsavedTextExchangeOf>,
  channels: ReadonlySet<UnsavedTextChannel>,
  { workspaceId, located }: { workspaceId: string; located: ReadonlyMap<string, string> },
  deadline: CollectDeadline,
  signal: AbortSignal | undefined
): Promise<Answered[]> {
  const answered: Answered[] = []
  const asks = [...channels].map((channel) => {
    const ask = exchange.ask(channel, workspaceId, located)
    const settled = ask.answer.then((answer) => {
      if (answer) {
        answered.push({ channel, requestId: ask.requestId, answer })
      }
    })
    return { channel, ask, settled }
  })
  try {
    await deadline.settle(Promise.all(asks.map((entry) => entry.settled)))
  } finally {
    for (const { channel, ask } of asks) {
      ask.close()
      const answeredInTime = answered.some((entry) => entry.requestId === ask.requestId)
      if (signal?.aborted || !answeredInTime) {
        channel.send({ type: 'released', requestId: ask.requestId, updates: [] })
      }
    }
  }
  return answered
}

function releaseOnce(
  located: ReadonlyMap<string, string>,
  answered: readonly Answered[]
): Collected['release'] {
  let released = false
  return async (updates, writes) => {
    if (released) {
      return
    }
    released = true
    const confirmed = await confirmWrites(located, writes)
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
          ...confirmed.get(update.path)
        }))
      })
    }
  }
}

function nothingCollected(silentPaths: string[]): Collected {
  return { texts: [], silentPaths, combinedDiffPaths: [], release: async () => {} }
}

/**
 * Requested path → the versions a window may move its baseline between: only for files that still
 * hold exactly what the revert wrote, so another program's later write stays a conflict.
 */
async function confirmWrites(
  located: ReadonlyMap<string, string>,
  writes: readonly RevertWrite[]
): Promise<Map<string, { diskBefore: string; diskAfter: string }>> {
  const realOf = new Map([...located].map(([real, path]) => [path, real]))
  const confirmed = new Map<string, { diskBefore: string; diskAfter: string }>()
  for (const { path, before, after } of writes) {
    const real = realOf.get(path)
    if (real && before && after && (await fileStillHolds(real, after))) {
      confirmed.set(path, { diskBefore: before.textSignature, diskAfter: after.textSignature })
    }
  }
  return confirmed
}
