import { defineDoc, defineExtension, hook, ToolTask } from '@earendil-works/pi-durable'

/**
 * One row per edit, saved before the effect and closed after it, as Quirky's own receipts are.
 * The library keeps the same intent in its task record but drops it once the call ends.
 */
export const EditIntents = defineDoc({
  kind: 'quirky.edit-intents',
  version: 1,
  scope: 'session',
  initial: () => ({ byTask: {} }),
  checkpointWhen: () => false
})

export function recordIntent(api, operation, context, meta) {
  return api.commit(async (tx) => {
    const intents = await tx.doc(EditIntents)
    intents.byTask[api.taskId] = { operation, state: 'intended', ...meta }
  }, context)
}

/** The host refused before any effect, so the intent is closed as not applied. */
export function recordRefused(api, context) {
  return api.commit(async (tx) => {
    const intents = await tx.doc(EditIntents)
    const intent = intents.byTask[api.taskId]
    if (intent?.state === 'intended') {
      intent.state = 'not-applied'
    }
  }, context)
}

export function recordApplied(api, context) {
  return api.commit(async (tx) => {
    const intents = await tx.doc(EditIntents)
    intents.byTask[api.taskId].state = 'applied'
  }, context)
}

/** Records what a person found out about an edit nobody can prove; false when none waits on them. */
export function settleEdit(harness, taskId, wasApplied, context) {
  return harness.commit(async (tx) => {
    const { byTask } = await tx.doc(EditIntents)
    const intent = Object.hasOwn(byTask, taskId) ? byTask[taskId] : undefined
    if (intent?.state !== 'intended') {
      return false
    }
    intent.state = wasApplied ? 'applied' : 'not-applied'
    intent.settledBy = 'person'
    return true
  }, context)
}

/** Edits whose outcome nobody recorded, settled by the outside world's receipt where it has one. */
export function unprovenEdits(intents, receiptState) {
  return Object.entries(intents?.byTask ?? {})
    .filter(([, intent]) => intent.state === 'intended')
    .map(([taskId, intent]) => ({
      taskId,
      operation: intent.operation,
      outcome: receiptState(taskId)
    }))
}

export const editsSettledByPerson = (intents) =>
  Object.entries(intents?.byTask ?? {})
    .filter(([, intent]) => intent.settledBy === 'person')
    .map(([taskId, { operation, state }]) => ({ taskId, operation, outcome: state }))

const WITHOUT_AN_ANSWER = new Set(['interrupted', 'aborted'])
const WRITE_TOOLS = new Set(['apply_edit', 'write_file'])

/**
 * Settles what the library can only call interrupted: a recorded or receipted edit is reported as
 * applied, and while one stays unproven every further edit is refused, whatever the model asks.
 * `receiptLookup` is the practice world's boolean in a drill, or an async function the host's
 * receipts answer for a scoped write.
 */
export function createUnprovenEditGate({ world, receiptLookup }) {
  const receiptState = (taskId) => {
    if (!receiptLookup) {
      return 'unknown'
    }
    return world.hasReceipt(taskId) ? 'applied' : 'not-applied'
  }
  const resolveReceipt = async (taskId, intent) => {
    if (typeof receiptLookup === 'function') {
      return receiptLookup(taskId, intent)
    }
    return receiptState(taskId)
  }
  const gate = defineExtension({
    name: 'unproven-edit-gate',
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call, api, context) => {
          if (!WRITE_TOOLS.has(call.name)) {
            return undefined
          }
          const intents = await api.snapshot(EditIntents, context)
          for (const [taskId, intent] of Object.entries(intents?.byTask ?? {})) {
            if (intent.state !== 'intended') {
              continue
            }
            if ((await resolveReceipt(taskId, intent)) === 'unknown') {
              return { block: 'An earlier edit may have run. A person has to check it first.' }
            }
          }
          return undefined
        },
        afterTool: async (_call, result, api, context) => {
          const codes = (result.diagnostics ?? []).map((diagnostic) => diagnostic.code)
          const intent = (await api.snapshot(EditIntents, context))?.byTask[api.taskId]
          if (!intent || !codes.some((code) => WITHOUT_AN_ANSWER.has(code))) {
            return undefined
          }
          const applied =
            intent.state === 'applied' || (await resolveReceipt(api.taskId, intent)) === 'applied'
          return applied
            ? {
                output: [
                  { type: 'text', text: `applied ${intent.operation}, found by its receipt` }
                ],
                isError: false
              }
            : undefined
        }
      })
    ]
  })
  return { gate, receiptState, resolveReceipt }
}
