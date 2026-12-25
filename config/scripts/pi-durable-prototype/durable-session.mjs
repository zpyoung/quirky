import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  createRegistry,
  defineDoc,
  Harness,
  InboxDoc,
  LiveDoc,
  ToolResultEntry
} from '@earendil-works/pi-durable'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'
import {
  Approval,
  ApprovalGate,
  approvedOperation,
  approvalKey,
  CI_KEY,
  CiResult,
  createToolExtension
} from './durable-tools.mjs'
import { createUnprovenEditGate, EditIntents, unprovenEdits } from './edit-intents.mjs'
import { openExternalWorld } from './external-world.mjs'
import { createHoldPoints } from './hold-point.mjs'
import { acquireOwnerLease } from './owner-lease.mjs'
import { createStandInModels } from './stand-in-model.mjs'

const context = BACKGROUND_CONTEXT

/** Which payload each request id was admitted with, stored in the same commit as the input. */
const InputFingerprints = defineDoc({
  kind: 'quirky.input-fingerprints',
  version: 1,
  scope: 'session',
  initial: () => ({ byRequest: {} }),
  checkpointWhen: () => false
})

export class RequestConflictError extends Error {
  constructor(requestId) {
    super(`Request ${requestId} was already used for another message`)
    this.name = 'RequestConflictError'
  }
}

const fingerprint = (text) => createHash('sha256').update(text).digest('hex')
const messageText = (message) =>
  typeof message?.content === 'string'
    ? message.content
    : (message?.content ?? []).map((part) => part.text ?? '').join('')

/**
 * One durable conversation. `guarded` adds what the library leaves to its host: an owner lease,
 * payload fingerprints, saved edit intents and a gate on edits that follow an unproven one.
 */
export async function openDurableSession(directory, options = {}) {
  const { guarded = false, approvals = false, receiptLookup = false } = options
  const world = openExternalWorld(directory)
  const hold = createHoldPoints(world, options.hold)
  const lease = guarded ? acquireOwnerLease(directory) : null
  const { models, model } = createStandInModels({ world, hold, ...options.model })
  const { gate, receiptState } = createUnprovenEditGate({ world, receiptLookup })
  const registry = createRegistry()
  registry.install(
    createToolExtension({ world, hold, recordsIntents: guarded, editPauses: options.editPauses })
  )
  if (guarded) {
    registry.install(gate)
  }
  if (approvals) {
    registry.install(ApprovalGate)
  }
  const reports = []
  const harness = await Harness.open(
    await openNodeSqliteStorage(join(directory, 'session.sqlite')),
    {
      models,
      registry,
      settings: {
        toolExecution: 'sequential',
        retry: { maxRetries: 3, baseDelayMs: 20 },
        ...options.settings
      },
      onReport: (report) => reports.push({ kind: report.kind, error: String(report.error) })
    },
    context
  )
  harness.observeCommits({ advance: () => world.log('commit'), end: () => {} })
  const root = await harness.root(context, { agent: { model } })

  const lookup = async (requestId) => {
    const found = await harness.commit(async (tx) => {
      const record = await tx.submissionByRequest(root.id, requestId)
      return record && { id: record.id, status: record.status, reason: record.reason ?? null }
    }, context)
    return found ?? { status: 'absent' }
  }

  const submit = async (requestId, text, whenBusy = 'followUp') => {
    hold('input:before-commit')
    const draft = { type: 'input', content: text, requestId, whenBusy }
    if (guarded) {
      await harness.commit(async (tx) => {
        const { byRequest } = await tx.doc(InputFingerprints)
        const known = byRequest[requestId]
        if (known !== undefined && known !== fingerprint(text)) {
          throw new RequestConflictError(requestId)
        }
        await root.admit(tx, draft)
        byRequest[requestId] = fingerprint(text)
      }, context)
      harness.resume()
    } else {
      await root.submit(draft, context)
    }
    hold('input:before-acknowledgement')
    return lookup(requestId)
  }

  const slots = async () => {
    const { tasks } = await harness.inspect(context)
    const live = []
    for (const { record, state } of tasks) {
      const document = await harness.snapshot(LiveDoc, record.conversationId, context)
      const slot = document?.tools?.find((tool) => tool.taskId === record.id)
      live.push({ taskId: record.id, kind: record.kind, state: state.kind, tool: slot?.name })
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
    return {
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
      live: await slots(),
      wake: harness.wake(),
      reports
    }
  }

  return {
    harness,
    root,
    context,
    world,
    hold,
    submit,
    lookup,
    state,
    slots,
    pendingApprovals,
    toolResults,
    resume: () => harness.resume(),
    async stop() {
      hold('stop:before-commit')
      const { withdrawn } = await root.abort(context)
      hold('stop:before-acknowledgement')
      return { withdrawn: withdrawn.length }
    },
    async approve(taskId, operation, allow) {
      const key = approvalKey({ operation })
      const outcome = await harness.signal(taskId, Approval, key, { allow }, context)
      hold('approval:before-acknowledgement')
      return outcome
    },
    async deliverCi(status) {
      const outcomes = []
      for (const slot of await slots()) {
        if (slot.tool === 'run_ci') {
          outcomes.push(await harness.signal(slot.taskId, CiResult, CI_KEY, { status }, context))
          hold('ci:before-acknowledgement')
        }
      }
      return outcomes
    },
    async close() {
      await harness.close(context)
      lease?.release()
    }
  }
}
