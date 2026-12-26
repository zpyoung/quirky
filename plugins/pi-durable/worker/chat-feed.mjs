import { defineDoc, LiveDoc, ToolResultEntry } from '@earendil-works/pi-durable'
import { createChatRuns } from './chat-runs.mjs'
import { ChildTasks } from './durable-tools.mjs'
import { EditIntents } from './edit-intents.mjs'
import { messageText } from './message-text.mjs'

/** Conversation ids are numeric at the storage layer; records here keep them as strings. */
function conversationKey(childId) {
  return /^\d+$/.test(childId) ? Number(childId) : childId
}

/** The last entry the host's chat has saved, so a reopen sends only what it may have missed. */
export const ChatCursor = defineDoc({
  kind: 'quirky.chat-cursor',
  version: 1,
  scope: 'session',
  initial: () => ({ entry: 0 }),
  checkpointWhen: () => false
})

const PAGE = 100
/** How an attempt ends that wrote only a part, whether or not another one follows it. */
const CUT_SHORT = new Set(['aborted', 'error'])

/**
 * Tells the host what the chat shows: every saved entry after the cursor, then the live state.
 * Everything is read back from the database, never from memory, so a replay says the same thing.
 */
export function createChatFeed(session, send, fail) {
  const { harness, root, context, receiptState, resolveReceipt } = session
  const runs = createChatRuns()
  const sentTools = new Map()
  const sentChildren = new Map()
  const callArguments = new Map()
  /** Messages a Stop took back before any run reached them. */
  const withdrawn = []
  let cursor = 0
  let current = null
  let sentPartial = ''
  let sentUnproven = '[]'
  let isReady = false
  let isReading = false
  let isStale = false

  const startRun = (run, events) => {
    const requests = runs.messages(run).flatMap(({ requestId }) => requestId ?? [])
    if (current?.run !== run) {
      endRun(events)
      current = { run, requests: 0 }
    }
    if (requests.length > current.requests) {
      current.requests = requests.length
      events.push({ kind: 'run', run, requests })
    }
  }

  const endRun = (events, failure) => {
    if (!current) {
      return
    }
    const settled = runs.messages(current.run).at(-1)
    events.push({
      kind: 'run-ended',
      run: current.run,
      reason: settled?.status === 'unanswered' ? settled.reason : null,
      ...(failure?.detail ? { detail: failure.detail } : {})
    })
    current = null
    sentTools.clear()
    callArguments.clear()
  }

  const toolEvent = (tool) => {
    const key = JSON.stringify([tool.state, tool.output])
    if (sentTools.get(tool.tool) === key) {
      return []
    }
    sentTools.set(tool.tool, key)
    return [{ kind: 'tool', ...tool }]
  }

  const entryEvents = (entry) => {
    const [message] = entry.model ?? []
    if (message?.role === 'assistant') {
      for (const part of Array.isArray(message.content) ? message.content : []) {
        if (part.type === 'toolCall') {
          callArguments.set(part.id, part.arguments)
        }
      }
      const text = messageText(message)
      const cut = CUT_SHORT.has(message.stopReason) ? { cut: true } : {}
      return text ? [{ kind: 'answer', answer: entry.byTaskId, text, done: true, ...cut }] : []
    }
    if (ToolResultEntry.is(entry) && entry.byTaskId !== undefined) {
      return toolEvent({
        tool: entry.byTaskId,
        name: message?.toolName ?? 'tool',
        input: callArguments.get(message?.toolCallId) ?? null,
        state: message?.isError ? 'failed' : 'completed',
        output: messageText(message)
      })
    }
    return []
  }

  const entriesAsEvents = (entries) => {
    const events = []
    for (const entry of entries) {
      const run = runs.of(entry.id)
      if (run !== null) {
        startRun(run, events)
      }
      events.push(...entryEvents(entry))
      cursor = entry.id
    }
    return events
  }

  const liveEvents = (live) => {
    const events = []
    const run = runs.noteLive(live.run)
    if (run === null) {
      endRun(events, live.runFailure)
      return events
    }
    startRun(run, events)
    const partial = messageText(live.generation?.message)
    if (partial && partial !== sentPartial) {
      events.push({ kind: 'answer', answer: live.run.taskId, text: partial, done: false })
    }
    sentPartial = partial
    if (live.generation?.retry) {
      events.push({ kind: 'retry', attempt: live.generation.attempt })
    }
    for (const slot of live.tools ?? []) {
      if (slot.taskId !== undefined && slot.status !== 'done') {
        const input = callArguments.get(slot.callId) ?? null
        events.push(...toolEvent({ tool: slot.taskId, name: slot.name, input, state: 'running' }))
      }
    }
    return events
  }

  /** An edit still running has no outcome yet; only one whose call is over is in doubt. */
  const readUnproven = async (intents) => {
    const entries = Object.entries(intents?.byTask ?? {}).filter(
      ([, intent]) => intent.state === 'intended'
    )
    const waiting = []
    for (const [taskId, intent] of entries) {
      const outcome = resolveReceipt ? await resolveReceipt(taskId, intent) : receiptState(taskId)
      if (outcome === 'unknown') {
        waiting.push({ taskId, operation: intent.operation, outcome })
      }
    }
    const { tasks } = waiting.length > 0 ? await harness.inspect(context) : { tasks: [] }
    const live = new Set(tasks.map(({ record }) => String(record.id)))
    return waiting.flatMap(({ taskId, operation }) =>
      live.has(taskId) ? [] : [{ taskId, operation }]
    )
  }

  /** Child conversations a tool started, projected so a settled child is not read as a lost one. */
  const readChildEvents = async () => {
    const doc = await harness.snapshot(ChildTasks, context)
    const records = Object.values(doc?.byChild ?? {})
    if (records.length === 0) {
      return []
    }
    const { tasks } = await harness.inspect(context)
    const events = []
    for (const record of records) {
      const live = tasks.filter(
        ({ record: task }) => String(task.conversationId) === record.childId
      )
      // No live task proves nothing on its own: the submission record says whether the child
      // finished, failed, or has not started yet.
      const submission = live.length
        ? null
        : await harness
            .commit(
              async (tx) =>
                (
                  await tx.submissionByRequest(
                    conversationKey(record.childId),
                    `child:${record.parentTaskId}`
                  )
                )?.status ?? null,
              context
            )
            .catch(() => null)
      const state = record.cancelled
        ? 'cancelled'
        : live.some(({ state: taskState }) => taskState.kind === 'sleeping')
          ? 'waiting'
          : live.length > 0 ||
              submission === null ||
              submission === 'queued' ||
              submission === 'placed'
            ? 'running'
            : submission === 'done'
              ? 'completed'
              : 'failed'
      const key = JSON.stringify([state, record.detached])
      if (sentChildren.get(record.childId) !== key) {
        sentChildren.set(record.childId, key)
        events.push({
          type: 'child-state',
          child: record.childId,
          parent: record.parentTaskId,
          state,
          detached: record.detached === true
        })
      }
    }
    return events
  }

  /** One transaction, so the live state is never older or newer than the entries beside it. */
  const readSaved = () =>
    harness.commit(async (tx) => {
      const query = { conversationId: root.id, order: 'ascending', minEntryId: cursor + 1 }
      const { items } = await tx.scanEntries(query, PAGE)
      const live = await tx.doc(LiveDoc, root.id)
      const intents = await tx.doc(EditIntents)
      // A document read in a transaction is a draft that ends with it.
      return { items, ...JSON.parse(JSON.stringify({ live, intents })) }
    }, context)

  const read = async () => {
    const { items, live, intents } = await readSaved()
    runs.noteLive(live.run)
    const isWhole = items.length < PAGE
    const events = [
      ...entriesAsEvents(items),
      ...(isWhole ? liveEvents(live) : []),
      ...withdrawn.splice(0)
    ]
    if (events.length > 0) {
      send({ type: 'chat', cursor, events, ...(isWhole ? {} : { more: true }) })
    }
    if (isWhole) {
      for (const frame of await readChildEvents()) {
        send(frame)
      }
    }
    if (!isWhole) {
      isStale = true
      return
    }
    const unproven = await readUnproven(intents)
    if (JSON.stringify(unproven) !== sentUnproven) {
      sentUnproven = JSON.stringify(unproven)
      send({ type: 'unproven-edits', edits: unproven })
    }
  }

  const publish = async () => {
    isStale = true
    if (!isReady || isReading) {
      return
    }
    isReading = true
    try {
      while (isStale) {
        isStale = false
        await read()
      }
    } finally {
      isReading = false
    }
  }

  const record = (submission) => {
    runs.record(submission)
    const { status, entry, requestId } = submission
    if (status === 'unanswered' && entry === undefined && requestId !== undefined) {
      withdrawn.push({ kind: 'withdrawn', request: requestId })
    }
  }

  const observation = harness.observeCommits({
    advance: ({ changes }) => {
      for (const change of changes) {
        if (change.type === 'submission' && change.value.conversationId === root.id) {
          record(change.value)
        }
      }
      publish().catch((error) => {
        observation.detach()
        fail(error)
      })
    },
    end: () => {}
  })

  return {
    stop: () => observation.detach(),
    /** Starts from the host's cursor. Until then commits only mark the feed stale. */
    async start() {
      const saved = await session.submissions()
      withdrawn.splice(0)
      saved.forEach(record)
      cursor = (await harness.snapshot(ChatCursor, context))?.entry ?? 0
      isReady = true
      await publish()
    },
    acknowledge: (entry) =>
      harness.commit(async (tx) => {
        const saved = await tx.doc(ChatCursor)
        saved.entry = Math.max(saved.entry, entry)
      }, context)
  }
}
