import { join } from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  AgentDoc,
  configure,
  createRegistry,
  Harness,
  LiveDoc,
  ProviderDoc
} from '@earendil-works/pi-durable'
import { SqliteStorage } from '@earendil-works/pi-durable/storage/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/pi-durable/storage/sqlite/node'
import {
  ApprovalGate,
  ChildTasks,
  createScopedApprovalGate,
  createToolExtension,
  ToolApproval
} from './durable-tools.mjs'
import { createUnprovenEditGate, settleEdit } from './edit-intents.mjs'
import { openExternalWorld } from './external-world.mjs'
import { createHoldPoints } from './hold-point.mjs'
import { createHostModels } from './host-models.mjs'
import { createHostTools } from './host-tools.mjs'
import { createVerificationExtension, VerificationReady } from './verification.mjs'
import { claimRequest } from './input-digests.mjs'
import { acquireOwnerLease } from './owner-lease.mjs'
import { clearSavedStop, readSavedStop } from './saved-stop.mjs'
import { checkSavedSession, claimSession } from './session-owner.mjs'
import { savedSubmissions } from './session-receipts.mjs'
import { createSessionSchedule } from './session-schedule.mjs'
import { createStandInModels } from './stand-in-model.mjs'
import { saveWorkerProcess } from './worker-process-record.mjs'

const context = BACKGROUND_CONTEXT
/** The stand-in model answers at once, so there is nothing to wait for between its attempts. */
const PRACTICE_RETRY_DELAY_MS = 20

/**
 * One durable conversation. `guarded` adds what the library leaves to its host: an owner lease, a
 * generation every write proves, checks that refuse a session before touching it, a schedule the
 * host reads while no worker runs, payload digests, saved edit intents, a gate on edits that follow
 * an unproven one, and a saved Stop that is applied before anything resumes.
 */
export async function openDurableSession(directory, options = {}) {
  const { guarded = false, approvals = false, receiptLookup = false } = options
  const world = openExternalWorld(directory, { recordsCalls: options.recordsCalls === true })
  const hold = createHoldPoints(world, options.hold)
  const lease = guarded ? acquireOwnerLease(directory) : null
  const standIn = createStandInModels({ world, hold, ...options.model })
  const hostModels = createHostModels(standIn)
  const hostTools = options.hostTools ? createHostTools(options.askHost) : null
  const { gate, receiptState, resolveReceipt } = createUnprovenEditGate({
    world,
    receiptLookup: hostTools
      ? async (taskId, intent) => {
          if (intent?.tool !== 'write_file') {
            return receiptLookup && typeof receiptLookup !== 'function'
              ? world.hasReceipt(taskId)
                ? 'applied'
                : 'not-applied'
              : 'unknown'
          }
          const reply = await hostTools.call('receipt', { taskId })
          return reply.ok ? reply.result.state : 'unknown'
        }
      : receiptLookup
  })
  const registry = createRegistry()
  registry.install(
    createToolExtension({
      world,
      hold,
      hostTools,
      recordsIntents: guarded,
      ciWaits: options.ciWaits === true,
      editPauses: options.editPauses
    })
  )
  if (guarded) {
    registry.install(gate)
  }
  if (hostTools) {
    registry.install(createScopedApprovalGate({ hostTools }))
    registry.install(createVerificationExtension({ hostTools }))
  }
  if (approvals) {
    registry.install(ApprovalGate)
  }
  const reports = []
  if (guarded) {
    checkSavedSession(directory, {
      claim: options.claim ?? null,
      isDrill: options.isDrill,
      taskVersion: (kind) => registry.snapshot().task(kind)?.definition.version
    })
    saveWorkerProcess(directory, options.claim?.host)
  }
  const database = await openNodeSqliteDatabase(join(directory, 'session.sqlite'))
  const generation = guarded ? await claimSession(database, options.claim ?? null) : null
  const storage = await SqliteStorage.open(database)

  let isResumed = false
  const resume = () => {
    isResumed = true
    harness.resume()
  }
  const schedule = guarded
    ? createSessionSchedule({
        directory,
        wakeUp: () => isResumed && harness.resume(),
        hasLiveWork: async () => (await harness.inspect(context)).tasks.length > 0,
        publish: (saved) => options.onSchedule?.(saved),
        onFailure: (error) => options.onFailure?.(error)
      })
    : null
  const addingWork = (work) => (schedule ? schedule.around(work) : work())

  const harness = await Harness.open(
    storage,
    {
      models: standIn.models,
      registry,
      settings: () => ({
        toolExecution: 'sequential',
        retry: {
          maxRetries: 3,
          baseDelayMs: hostModels.retryDelayMs() ?? PRACTICE_RETRY_DELAY_MS
        },
        // A message sent as a run failed would otherwise wait, unanswered, for the one after it.
        afterFailedRun: 'continue',
        ...options.settings
      }),
      ...(schedule ? { onWake: schedule.changed } : {}),
      onReport: (report) => {
        reports.push({ kind: report.kind, error: String(report.error) })
        if (report.kind === 'storage_failed') {
          options.onFailure?.(report.error)
        }
      }
    },
    context
  )
  harness.observeCommits({ advance: () => world.log('commit'), end: () => {} })
  const root = await harness.root(context, { agent: { model: standIn.model } })

  let askedBy = []
  hostModels.askThrough(async ({ providerSession, isCompaction, ...request }) => {
    const [own, live] = await Promise.all([
      harness.snapshot(ProviderDoc, root.id, context),
      harness.snapshot(LiveDoc, root.id, context)
    ])
    const inputs = await Promise.all(
      (live?.run?.inputs ?? []).map((id) => storage.submission(id, context))
    )
    const requests = inputs.flatMap((input) => input?.requestId ?? [])
    // A compaction may outlast the run it was started for.
    askedBy = requests.length > 0 ? requests : askedBy
    options.askHost?.({
      type: 'model-request',
      ...request,
      kind: isCompaction ? 'compaction' : own?.sessionId === providerSession ? 'turn' : 'delegate',
      requests: askedBy
    })
  })

  /** Saved with the message it was chosen for, so a reopened session never runs another model. */
  const chooseModel = async (tx, choice) => {
    const { effort, ...model } = choice ?? standIn.model
    const thinkingLevel = effort ?? null
    const saved = await tx.doc(AgentDoc, root.id)
    const isSame =
      saved.model?.provider === model.provider &&
      saved.model.modelId === model.modelId &&
      (saved.thinkingLevel ?? null) === thinkingLevel
    if (!isSame) {
      await configure(tx, root.id, { model, thinkingLevel })
    }
  }

  const lookup = async (requestId) => {
    const found = await harness.commit(async (tx) => {
      const record = await tx.submissionByRequest(root.id, requestId)
      return record && { id: record.id, status: record.status, reason: record.reason ?? null }
    }, context)
    return found ?? { status: 'absent' }
  }

  const submit = async (requestId, text, whenBusy = 'followUp', choice = null) => {
    hold('input:before-commit')
    const draft = { type: 'input', content: text, requestId, whenBusy }
    if (guarded) {
      const isClaimed = await addingWork(() =>
        harness.commit(async (tx) => {
          const claimed = await claimRequest(tx, requestId, text)
          if (claimed) {
            await chooseModel(tx, choice)
            await root.admit(tx, draft)
          }
          return claimed
        }, context)
      )
      if (!isClaimed) {
        return { outcome: 'conflict' }
      }
      resume()
    } else {
      await root.submit(draft, context)
    }
    hold('input:before-acknowledgement')
    return { outcome: 'saved', ...(await lookup(requestId)) }
  }

  /** Required children stop with the parent; a detached child has its own owner and goes on. */
  const abortRequiredChildren = async () => {
    const doc = await harness.snapshot(ChildTasks, context)
    for (const record of Object.values(doc?.byChild ?? {})) {
      if (record.detached || record.cancelled) {
        continue
      }
      const child = await harness.conversation(Number(record.childId), context)
      await child?.abort(context)
      await harness.commit(async (tx) => {
        const children = await tx.doc(ChildTasks)
        const current = children.byChild[record.childId]
        if (current) {
          current.cancelled = true
        }
      }, context)
    }
  }

  const stop = async (stopId) => {
    hold('stop:before-commit')
    await abortRequiredChildren()
    const { withdrawn } = await root.abort(context)
    hold('stop:before-acknowledgement')
    clearSavedStop(directory, stopId)
    return { withdrawn: withdrawn.length }
  }

  const submissions = () => savedSubmissions(storage, root.id, context)

  const close = async () => {
    schedule?.end()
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
    generation,
    receiptState,
    resolveReceipt,
    hostTools,
    addingWork,
    submit,
    lookup,
    stop,
    close,
    hostModels,
    resume,
    /** Applies a Stop its worker died with, so resuming can't run the work it was meant to end. */
    async applySavedStop() {
      const saved = guarded ? readSavedStop(directory) : null
      if (saved !== null) {
        await stop(saved)
      }
      return saved
    },
    settleEdit: (taskId, wasApplied) => settleEdit(harness, taskId, wasApplied, context),
    /**
     * Signals the verification task for this request whether it is parked or still asking:
     * the library stores the value, so a signal that lands before the park wakes it at once
     * instead of leaving it asleep on already-settled evidence.
     */
    async verificationWake({ requestKey }) {
      return addingWork(async () => {
        const { tasks } = await harness.inspect(context)
        for (const { record } of tasks) {
          if (
            record.kind === 'quirky.verify-answer' &&
            record.state.checkpoint?.requestKey === requestKey
          ) {
            await harness.signal(record.id, VerificationReady, requestKey, { requestKey }, context)
          }
        }
      })
    },
    /** Delivers the owner's decision to the parked write; the host recorded it first. */
    async deliverApproval({ taskId, digest, allow, expiresAt }) {
      return addingWork(() =>
        harness.signal(
          Number(taskId),
          ToolApproval,
          `write:${digest}`,
          { allow, digest, expiresAt },
          context
        )
      )
    },
    submissions
  }
}
