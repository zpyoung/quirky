import { randomUUID } from 'node:crypto'
import { eventually } from './harness-bridge-host.mjs'

export const newOperation = () => `${Date.now()}-${randomUUID().replaceAll('-', '')}`

/** What the app's windows hold unsaved, and what each undo told them it wrote. */
export function openWindows() {
  const windows = {
    texts: [],
    silentPaths: [],
    told: [],
    /** Runs once, after the next time the windows are asked. */
    afterAsked: null,
    gateway: {
      collect: async ({ paths }) => {
        const mine = ({ path }) => paths.includes(path)
        const texts = windows.texts.filter(mine)
        const silentPaths = windows.silentPaths.filter((path) => paths.includes(path))
        const act = windows.afterAsked
        windows.afterAsked = null
        act?.()
        return {
          texts,
          silentPaths,
          combinedDiffPaths: [],
          release: async (updates, writes) => {
            windows.told.push(...writes)
            for (const { path, expected, text } of updates) {
              const held = windows.texts.find((entry) => entry.path === path)
              if (held?.text === expected) {
                held.text = text
              }
            }
          }
        }
      }
    }
  }
  return windows
}

/**
 * The host's own undo, card and agent's note over a chat of the harness host: the same code the app
 * runs, with stand-ins for its windows. `journalDatabase` is another database to keep them in, as a
 * restarted Quirky opens its own again.
 */
export function openUndoHost(host, chat, { windows = openWindows(), journalDatabase } = {}) {
  const { sessionId, parts } = chat
  const { store, journal, adapter, logger, resolveWorkspacePath } = parts
  const database = () => journalDatabase ?? parts.journalDatabase
  const deps = {
    store,
    adapter,
    logger,
    resolveWorkspacePath,
    journalDatabase: database(),
    unsavedText: windows.gateway,
    agents: { registration: () => undefined }
  }
  const session = { journal, child: null, operationalRevision: 0 }
  let lane = Promise.resolve()
  const serialize = (_sessionId, task) => {
    const run = lane.then(task)
    lane = run.catch(() => {})
    return run
  }
  const fileChangeNotes = new host.FileChangeNotes(database)
  const turnUndos = new host.TurnUndoRecords(database)
  const sessions = new Map([[sessionId, session]])
  const checkpoints = host.createStructuredAgentSessionRewindCheckpoints(() => ({
    deps,
    sessions,
    runtimeState: {},
    clientDelivery: { childWorkOpen: () => false }
  }))
  const undo = host.createHostTurnUndo({
    context: () => ({
      deps,
      sessions,
      conversation: async () => session,
      openConversation: async () => session,
      serialize,
      publish: () => {},
      wakeDelivery: () => {},
      now: Date.now
    }),
    // The fence that rewind and Loops take too, as the app hands it to undo.
    checkpoints: () => ({
      runWithWorkspaceRestoreFence: checkpoints.runWithWorkspaceRestoreFence,
      listActiveWriters: async () => []
    }),
    records: { editVersions: chat.editVersions, turnUndos, fileChangeNotes },
    checkPlan: { refresh: (id) => parts.checkPlan().refresh(id) }
  })
  const review = host.createHostTurnReview(
    () => deps,
    async () => [],
    { openJournal: () => journal, forgetNotes: () => {} }
  )
  const observer = host.createHostTurnObserver(() => deps, review, chat.editVersions)
  chat.onCommit(() => observer.observe(sessionId, journal))
  chat.beforeSend((clientMessageId) => review.captureStart(sessionId, clientMessageId))
  observer.observe(sessionId, journal)

  const cardRow = async (turnId) =>
    (await chat.rows()).find(({ body }) => body.kind === 'turn-changes' && body.turnId === turnId)
  return {
    windows,
    undos: turnUndos,
    cardRow,
    onOpened: () => undo.onOpened(sessionId),
    /** Runs `send` and answers with the id of its turn, once that turn's card is in the chat. */
    async play(send) {
      await send()
      const { turnId } = (await chat.turns()).at(-1)
      await eventually('the card of the turn', () => cardRow(turnId))
      return turnId
    },
    async review(turnId) {
      return host.readTurnChangesReview((await cardRow(turnId)).body.review)
    },
    preview: (turnId, paths) => undo.preview({ sessionId, turnId, ...(paths ? { paths } : {}) }),
    /** One press of the confirmation; the same `operation` is the same press sent again. */
    press(turnId, previewId, operation = newOperation()) {
      const fields = { turnId, previewId }
      return undo.undo(
        { callerKey: 'client-1' },
        {
          envelope: {
            sessionId,
            clientOperationId: operation,
            expectedRuntimeFence: store.getRecord(sessionId).lease.runtimeFence,
            payloadFingerprint: host.structuredAgentSessionPayloadFingerprint({
              method: 'agentSession.turnUndo',
              sessionId,
              fields
            })
          },
          ...fields
        }
      )
    },
    /** What the agent gets with the next message, and nothing before that. */
    nextMessage: (text) =>
      fileChangeNotes.attach(sessionId, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text }]
      })?.body.blocks[0].text ?? text
  }
}
