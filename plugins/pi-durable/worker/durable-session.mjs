import { join } from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createRegistry, Harness } from '@earendil-works/pi-durable'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'
import { ApprovalGate, createToolExtension } from './durable-tools.mjs'
import { createUnprovenEditGate, settleEdit } from './edit-intents.mjs'
import { openExternalWorld } from './external-world.mjs'
import { createHoldPoints } from './hold-point.mjs'
import { claimRequest } from './input-digests.mjs'
import { acquireOwnerLease } from './owner-lease.mjs'
import { clearSavedStop, readSavedStop } from './saved-stop.mjs'
import { createStandInModels } from './stand-in-model.mjs'

const context = BACKGROUND_CONTEXT
const SUBMISSION_PAGE = 500

/**
 * One durable conversation. `guarded` adds what the library leaves to its host: an owner lease,
 * payload digests, saved edit intents, a gate on edits that follow an unproven one, and a saved
 * Stop that is applied before anything resumes.
 */
export async function openDurableSession(directory, options = {}) {
  const { guarded = false, approvals = false, receiptLookup = false } = options
  const world = openExternalWorld(directory, { recordsCalls: options.recordsCalls === true })
  const hold = createHoldPoints(world, options.hold)
  const lease = guarded ? acquireOwnerLease(directory) : null
  const { models, model } = createStandInModels({ world, hold, ...options.model })
  const { gate, receiptState } = createUnprovenEditGate({ world, receiptLookup })
  const registry = createRegistry()
  registry.install(
    createToolExtension({
      world,
      hold,
      recordsIntents: guarded,
      ciWaits: options.ciWaits === true,
      editPauses: options.editPauses
    })
  )
  if (guarded) {
    registry.install(gate)
  }
  if (approvals) {
    registry.install(ApprovalGate)
  }
  const reports = []
  const storage = await openNodeSqliteStorage(join(directory, 'session.sqlite'))
  const harness = await Harness.open(
    storage,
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
      const isClaimed = await harness.commit(async (tx) => {
        const claimed = await claimRequest(tx, requestId, text)
        if (claimed) {
          await root.admit(tx, draft)
        }
        return claimed
      }, context)
      if (!isClaimed) {
        return { outcome: 'conflict' }
      }
      harness.resume()
    } else {
      await root.submit(draft, context)
    }
    hold('input:before-acknowledgement')
    return { outcome: 'saved', ...(await lookup(requestId)) }
  }

  const stop = async (stopId) => {
    hold('stop:before-commit')
    const { withdrawn } = await root.abort(context)
    hold('stop:before-acknowledgement')
    clearSavedStop(directory, stopId)
    return { withdrawn: withdrawn.length }
  }

  const submissions = async () => {
    const found = []
    let page
    do {
      const query = { conversationId: root.id }
      page = await storage.scanSubmissions(query, SUBMISSION_PAGE, page?.next, context)
      found.push(...page.items)
    } while (page.next)
    return found
  }

  const close = async () => {
    await harness.close(context)
    lease?.release()
  }

  return {
    harness,
    root,
    context,
    world,
    hold,
    reports,
    receiptState,
    submit,
    lookup,
    stop,
    close,
    resume: () => harness.resume(),
    /** Applies a Stop its worker died with, so resuming can't run the work it was meant to end. */
    async applySavedStop() {
      const saved = guarded ? readSavedStop(directory) : null
      if (saved !== null) {
        await stop(saved)
      }
      return saved
    },
    settleEdit: (taskId, wasApplied) => settleEdit(harness, taskId, wasApplied, context),
    submissions,
    /** Every message this conversation holds, by the request id it was sent under. */
    receipts: async () =>
      (await submissions()).flatMap(({ id, status, requestId }) =>
        requestId === undefined ? [] : [{ requestId, submission: String(id), status }]
      )
  }
}
