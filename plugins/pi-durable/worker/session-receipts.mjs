import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { createRegistry, Harness, LiveDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'
import { ChatCursor } from './chat-feed.mjs'
import { acquireOwnerLease } from './owner-lease.mjs'
import { checkSavedSession } from './session-owner.mjs'

const SUBMISSION_PAGE = 500

export async function savedSubmissions(storage, conversationId, context) {
  const found = []
  let page
  do {
    page = await storage.scanSubmissions({ conversationId }, SUBMISSION_PAGE, page?.next, context)
    found.push(...page.items)
  } while (page.next)
  return found
}

/**
 * What this session was sent and what became of it, by the ids each side gave it: the host's
 * request, and the library's submission, conversation and task. `position` is the last entry the
 * host's chat had saved. It recovers and starts nothing, so a host can ask before it opens the chat.
 */
export async function readReceipts(directory, { claim, isDrill }) {
  const lease = acquireOwnerLease(directory)
  const path = join(directory, 'session.sqlite')
  try {
    if (!existsSync(path)) {
      return { receipts: [], position: 0 }
    }
    checkSavedSession(directory, { claim, isDrill })
    const context = BACKGROUND_CONTEXT
    const storage = await openNodeSqliteStorage(path)
    const options = { models: createModels(), registry: createRegistry(), readOnly: true }
    const harness = await Harness.open(storage, options, context)
    try {
      const conversation = ROOT_CONVERSATION_ID
      const run = (await harness.snapshot(LiveDoc, conversation, context))?.run
      const position = (await harness.snapshot(ChatCursor, context))?.entry ?? 0
      const taskOf = async ({ id, answer }) => {
        const saved = answer && (await storage.entry(answer, context))
        return saved?.entry.byTaskId ?? (run?.inputs.includes(id) ? run.taskId : undefined)
      }
      const receipts = []
      for (const saved of await savedSubmissions(storage, conversation, context)) {
        if (saved.requestId !== undefined) {
          const { requestId, status, reason, entry } = saved
          const task = await taskOf(saved)
          receipts.push({
            requestId,
            submission: String(saved.id),
            conversation: String(conversation),
            status,
            ...(reason === undefined ? {} : { reason }),
            ...(entry === undefined ? {} : { entry }),
            ...(task === undefined ? {} : { task: String(task) })
          })
        }
      }
      return { receipts, position }
    } finally {
      await harness.close(context)
    }
  } finally {
    lease.release()
  }
}
