import { InboxDoc, LiveDoc, ToolResultEntry } from '@earendil-works/pi-durable'
import {
  Approval,
  ChildTasks,
  approvalKey,
  approvedOperation,
  CI_KEY,
  CI_TOOL,
  CiResult
} from './durable-tools.mjs'
import { EditIntents, editsSettledByPerson, unprovenEdits } from './edit-intents.mjs'
import { messageText } from './message-text.mjs'

/**
 * What a drill reads and does that Quirky does not: the whole session state, and the CI and
 * approval waits that have no real source yet.
 */
export function inspectSession({
  harness,
  root,
  context,
  hold,
  reports,
  receiptState,
  addingWork
}) {
  const slots = async () => {
    const { tasks } = await harness.inspect(context)
    const live = []
    for (const { record, state } of tasks) {
      const document = await harness.snapshot(LiveDoc, record.conversationId, context)
      const slot = document?.tools?.find((tool) => tool.taskId === record.id)
      live.push({
        taskId: record.id,
        kind: record.kind,
        state: state.kind,
        tool: slot?.name,
        conversationId: String(record.conversationId)
      })
    }
    return live
  }

  const pendingApprovals = async () => {
    const { tasks } = await harness.inspect(context)
    return tasks
      .filter(({ state }) => state.kind === 'sleeping')
      .flatMap(({ record }) =>
        (record.state.signals ?? [])
          .filter((signal) => signal.signal === Approval.name)
          .map((signal) => ({ taskId: record.id, operation: approvedOperation(signal.key) }))
      )
  }

  const toolResults = async () => {
    const results = []
    let conversations
    do {
      conversations = await harness.commit(
        (tx) => tx.scanConversations({}, 100, conversations?.next),
        context
      )
      for (const { id } of conversations.items) {
        const conversation = await harness.conversation(id, context)
        const page = await conversation.entries({ order: 'ascending' }, 500, undefined, context)
        for (const entry of page.items.filter((item) => ToolResultEntry.is(item))) {
          const message = entry.model?.[0]
          results.push({
            tool: message?.toolName,
            isError: message?.isError === true,
            text: messageText(message),
            taskId: entry.byTaskId,
            codes: (entry.data?.diagnostics ?? []).map((diagnostic) => diagnostic.code)
          })
        }
      }
    } while (conversations.next)
    return results
  }

  const state = async () => {
    const page = await root.entries({ order: 'ascending' }, 500, undefined, context)
    const inbox = await harness.snapshot(InboxDoc, root.id, context)
    const live = await harness.snapshot(LiveDoc, root.id, context)
    const intents = await harness.snapshot(EditIntents, context)
    const children = await harness.snapshot(ChildTasks, context)
    return {
      children: Object.values(children?.byChild ?? {}),
      userTexts: page.items.flatMap((entry) =>
        (entry.model ?? []).filter((message) => message.role === 'user').map(messageText)
      ),
      answers: page.items.flatMap((entry) =>
        (entry.model ?? [])
          .filter((message) => message.role === 'assistant')
          .map((message) => ({ text: messageText(message), stopReason: message.stopReason }))
      ),
      queued: (inbox?.items ?? []).map((item) => messageText({ content: item.content })),
      runFailure: live?.runFailure?.reason ?? null,
      toolResults: await toolResults(),
      unproven: unprovenEdits(intents, receiptState),
      settledByPerson: editsSettledByPerson(intents),
      live: await slots(),
      wake: harness.wake(),
      reports
    }
  }

  return {
    state,
    pendingApprovals,
    async approve(taskId, operation, allow) {
      const key = approvalKey({ operation })
      const outcome = await addingWork(() =>
        harness.signal(taskId, Approval, key, { allow }, context)
      )
      hold('approval:before-acknowledgement')
      return outcome
    },
    async deliverCi(status) {
      const outcomes = []
      for (const slot of await slots()) {
        if (slot.tool === CI_TOOL) {
          outcomes.push(
            await addingWork(() =>
              harness.signal(slot.taskId, CiResult, CI_KEY, { status }, context)
            )
          )
          hold('ci:before-acknowledgement')
        }
      }
      return outcomes
    }
  }
}
