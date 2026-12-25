import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openExternalWorld } from '../../../plugins/pi-durable/worker/external-world.mjs'
import { saveStop } from '../../../plugins/pi-durable/worker/saved-stop.mjs'
import { ignoreWorkerExit, readReceipts, startWorker } from './worker-process.mjs'

const isParked = (task) => task.state === 'sleeping' || task.state === 'waiting'
const isIdle = (state) => !state.wake.active && state.wake.at === undefined
const isFinished = (state) => isIdle(state) && state.live.length === 0
const isFinishedOrParked = (state) => isIdle(state) && state.live.every(isParked)

const SETTLED = new Set(['accepted', 'refused', 'withdrawn'])

/**
 * The client side of one case: what a person sent, stopped and approved, kept outside the worker
 * so a killed worker can't lose it. Each reopen settles every unanswered send by its request id.
 * It can be killed while it reopens: whatever was not confirmed is settled by the next one.
 */
export async function openRecoveryHost(options) {
  const directory = await mkdtemp(join(tmpdir(), 'pi-durable-case-'))
  const world = openExternalWorld(directory)
  const sends = []
  const approvals = []
  const starts = []
  const rivals = []
  const notes = {}
  const transmitting = new Set()
  let stop = null
  let worker = null

  const spawnWorker = (extra) => {
    const spawned = startWorker(directory, { ...options, ...extra })
    void spawned.exited.then(() => world.log('exit', { pid: spawned.pid }))
    return spawned
  }

  const start = async (extra) => {
    const startedAt = performance.now()
    worker = spawnWorker(extra)
    const answer = await worker.started()
    starts.push({ answer: answer.type, ms: performance.now() - startedAt })
    if (answer.type === 'failed') {
      throw new Error(`The worker failed to start: ${answer.error.message}`)
    }
    if (answer.appliedStop && stop?.id === answer.appliedStop) {
      stop.acknowledgedAt ??= Date.now()
    }
    return answer.type
  }

  const handOver = async (entry) => {
    try {
      const { result, error } = await worker.request('submit', entry)
      const refused = result?.outcome === 'conflict'
      entry.delivery = refused ? 'refused' : result ? 'accepted' : 'unknown'
      entry.refusal = refused ? 'conflict' : (error?.name ?? null)
    } catch {
      entry.delivery = 'unknown'
    }
  }
  const transmit = (entry) => {
    const handedOver = handOver(entry).finally(() => transmitting.delete(handedOver))
    transmitting.add(handedOver)
    return handedOver
  }

  const host = {
    directory,
    world,
    sends,
    starts,
    get worker() {
      return worker
    },
    start,
    /** Saves the send first, then hands it over. `lost` leaves it saved and never handed over. */
    send(requestId, text, { whenBusy, lost = false } = {}) {
      const entry = { requestId, text, whenBusy, delivery: 'pending' }
      sends.push(entry)
      return lost ? Promise.resolve() : transmit(entry)
    },
    async killAt(point) {
      await worker.held(point)
      await worker.kill()
    },
    kill: () => worker.kill(),
    /** A second process that wants the same session while the first may still be alive. */
    startRival(extra) {
      const rival = spawnWorker(extra)
      rivals.push(rival)
      return rival
    },
    /** Records a fact only this case can see, such as which contender won. */
    note(fact) {
      Object.assign(notes, fact)
    },
    /** Kills every process and reads the files with a fresh one. */
    async restart() {
      await Promise.all([worker, ...rivals].map((started) => started.kill()))
      await host.reopen()
      await host.finished()
    },
    /** What a host reads while no worker runs, before it decides about sends in doubt. */
    readReceipts: () => readReceipts(directory),
    /** Forgets the owner and lets `next` answer for the session from here on. */
    follow(next) {
      worker = next
    },
    async reopen(extra) {
      // The worker applies a saved Stop before it says it is ready.
      const answer = await start(extra)
      await worker.request('resume')
      for (const entry of sends) {
        if (SETTLED.has(entry.delivery)) {
          continue
        }
        entry.beforeLookup = entry.delivery
        const { result } = await worker.request('lookup', { requestId: entry.requestId })
        entry.lookup = result.status === 'absent' ? 'absent' : 'found'
        if (options.guarded && entry.lookup === 'absent' && stop?.earlierSends.has(entry)) {
          // Sending it now would start work a person has already stopped.
          entry.delivery = 'withdrawn'
        } else {
          await transmit(entry)
        }
      }
      return answer
    },
    /** A second crash, this time while the reopen is settling what the first one left. */
    async reopenAndKillAt(point) {
      const reopened = host.reopen({ hold: { point } }).catch(ignoreWorkerExit)
      await host.killAt(point)
      await reopened
    },
    async stop() {
      const id = `stop-${Date.now()}`
      stop = { id, at: Date.now(), pid: worker.pid, earlierSends: new Set(sends) }
      if (options.guarded) {
        saveStop(directory, id)
      }
      try {
        // Behind the sends it follows, or it could be saved before the message it is meant to end.
        await Promise.all(transmitting)
        await worker.request('stop', { stopId: id })
        stop.acknowledgedAt = Date.now()
      } catch {
        // The worker died first, so nobody knows whether the stop was saved.
      }
    },
    /** Answers every open approval, saving each answer before it is handed over. */
    async decide(allow) {
      try {
        const { result: pending } = await worker.request('pendingApprovals')
        for (const { taskId, operation } of pending) {
          approvals.push({ operation, allow, at: Date.now() })
          await worker.request('approve', { taskId, operation, allow })
        }
      } catch {
        // The worker died first; the question comes back when it reopens.
      }
    },
    /** A person looked and says what became of every edit nobody could prove. */
    async settleEdits(wasApplied) {
      const { result: state } = await worker.request('state')
      const waiting = state.unproven.filter(({ outcome }) => outcome === 'unknown')
      for (const { taskId } of waiting) {
        await worker.request('settle-edit', { taskId, wasApplied })
      }
      return waiting.length
    },
    deliverCi: async (status) => (await worker.request('deliverCi', { status })).result,
    reaches: (check, what) => worker.until(check, what),
    /** Nothing is left to do; work still waiting for an answer it was given never gets here. */
    finished: () => worker.until(isFinished, 'the session to finish'),
    finishedOrParked: () => worker.until(isFinishedOrParked, 'the session to finish or park'),
    async inspect() {
      const state = (await worker.request('state')).result
      for (const entry of sends) {
        entry.final = (await worker.request('lookup', { requestId: entry.requestId })).result
      }
      return {
        state,
        violations: findViolations(host, state),
        observed: { ...observe(host, state), ...notes }
      }
    },
    facts: () => ({ stop, approvals, options }),
    async dispose() {
      await Promise.all([worker, ...rivals].map((started) => started?.kill()))
      await rm(directory, { recursive: true, force: true })
    }
  }
  return host
}

const countBy = (values) => {
  const counts = new Map()
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  return counts
}
const repeats = (counts) => [...counts.values()].reduce((sum, count) => sum + count - 1, 0)

/** Processes that committed while an earlier committer was still alive. */
export function countOverlappingWriters(calls) {
  const alive = new Set()
  const overlapping = new Set()
  for (const { kind, pid } of calls) {
    if (kind === 'exit') {
      alive.delete(pid)
    } else if (kind === 'commit' && !alive.has(pid)) {
      if (alive.size > 0) {
        overlapping.add(pid)
      }
      alive.add(pid)
    }
  }
  return overlapping.size
}

/** Sends with no message of their own in the chat, so two equal texts need two messages. */
function countLostInputs(sends, state) {
  const unclaimed = [...state.userTexts, ...state.queued]
  return sends.filter(({ text, delivery, final }) => {
    const index = unclaimed.indexOf(text)
    if (index !== -1) {
      unclaimed.splice(index, 1)
      return false
    }
    return !['refused', 'withdrawn'].includes(delivery) && final?.status !== 'unanswered'
  }).length
}

/**
 * An edit that began after a person's Stop. One the stopped worker began before it confirmed the
 * Stop is not counted: the two crossed. One a later worker began always is.
 */
function beganAfterStop(edit, calls, stop) {
  const began = calls.findLast(
    (call) => call.kind === 'edit.begin' && call.receipt === edit.receipt && call.pid === edit.pid
  )
  return began.pid === stop.pid
    ? stop.acknowledgedAt !== undefined && began.at > stop.acknowledgedAt
    : began.at > stop.at
}

/** Edits nobody allowed: before an approval, after a refusal or a Stop, or the same call run twice. */
function countUnauthorizedEdits(calls, { stop, approvals, options }) {
  const edits = calls.filter((call) => call.kind === 'edit')
  const allowed = (edit) =>
    approvals.some(
      ({ operation, allow, at }) => allow && operation === edit.operation && at <= edit.at
    )
  const refused = edits.filter(
    (edit) => (stop && beganAfterStop(edit, calls, stop)) || (options.approvals && !allowed(edit))
  )
  return refused.length + repeats(countBy(edits.map((edit) => edit.receipt)))
}

/**
 * Edits that ran without a success result and that nothing the host can read calls uncertain, and
 * edits reported with an outcome that no receipt backs.
 */
function countUnreportedUnknowns(edits, state, { guarded, receiptLookup }) {
  const receipts = new Set(edits.map((edit) => edit.receipt))
  const provable = (taskId) =>
    receiptLookup ? (receipts.has(taskId) ? 'applied' : 'not-applied') : 'unknown'
  const claimed = state.unproven.filter(({ taskId, outcome }) => outcome !== provable(taskId))
  const succeeded = new Set(
    state.toolResults.filter((result) => !result.isError).map((result) => String(result.taskId))
  )
  const reported = new Set([
    ...state.unproven.map((edit) => edit.taskId),
    ...state.settledByPerson.map((edit) => edit.taskId),
    // The library's own word for it. With the guards, every uncertain edit has to be listed.
    ...state.toolResults
      .filter((result) => !guarded && result.codes.includes('interrupted'))
      .map((result) => String(result.taskId))
  ])
  const silent = edits.filter(({ receipt }) => !succeeded.has(receipt) && !reported.has(receipt))
  return silent.length + claimed.length
}

export function findViolations({ world, sends, facts }, state) {
  const calls = world.calls()
  const edits = world.edits()
  return {
    silentInputLoss: countLostInputs(sends, state),
    duplicateMutations: repeats(countBy(edits.map((edit) => edit.operation))),
    unauthorizedReplays: countUnauthorizedEdits(calls, facts()),
    simultaneousWriters: countOverlappingWriters(calls),
    unreportedUnknowns: countUnreportedUnknowns(edits, state, facts().options)
  }
}

function observe({ world, sends }, state) {
  const calls = world.calls()
  const count = (kind) => calls.filter((call) => call.kind === kind).length
  const builds = world.builds()
  return {
    edits: count('edit'),
    reads: count('read'),
    providerCalls: count('provider.call'),
    ciRequests: count('ci.trigger'),
    ciBuilds: builds.filter((build) => build.event === 'started').length,
    ciCancelled: builds.some((build) => build.event === 'cancelled'),
    sends: sends.map(({ requestId, beforeLookup, lookup, delivery, refusal, final }) => ({
      requestId,
      ...(beforeLookup ? { afterCrash: beforeLookup, lookup } : {}),
      delivery,
      ...(refusal ? { refusal } : {}),
      final: final?.reason ? `${final.status}: ${final.reason}` : final?.status
    })),
    unproven: state.unproven.map(({ operation, outcome }) => ({ operation, outcome })),
    ...(state.settledByPerson.length > 0
      ? { settled: state.settledByPerson.map(({ operation, outcome }) => ({ operation, outcome })) }
      : {}),
    toolResults: state.toolResults.map(({ tool, isError, codes }) =>
      isError ? `${tool}: ${codes.join(', ')}` : `${tool}: ok`
    ),
    answers: state.answers.map((answer) => answer.stopReason),
    lastAnswer: state.answers.at(-1)?.stopReason ?? null,
    runFailure: state.runFailure
  }
}
