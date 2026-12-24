import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openExternalWorld } from './external-world.mjs'
import { startWorker } from './worker-process.mjs'

const isParked = (task) => task.state === 'sleeping' || task.state === 'waiting'
const isQuiet = (state) =>
  !state.wake.active && state.wake.at === undefined && state.live.every(isParked)

/**
 * The client side of one case: what a person sent, stopped and approved, kept outside the worker
 * so a killed worker can't lose it. Each reopen settles every unanswered send by its request id.
 */
export async function openRecoveryHost(options) {
  const directory = await mkdtemp(join(tmpdir(), 'pi-durable-case-'))
  const world = openExternalWorld(directory)
  const sends = []
  const approvals = []
  const starts = []
  const rivals = []
  const notes = {}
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
    starts.push({ answer: answer.event, ms: performance.now() - startedAt })
    if (answer.event === 'failed') {
      throw new Error(`The worker failed to start: ${answer.error.message}`)
    }
    return answer.event
  }

  const transmit = async (entry) => {
    try {
      const { result, error } = await worker.request('submit', entry)
      entry.delivery = result ? 'accepted' : error.conflict ? 'refused' : 'unknown'
      entry.refusal = error?.name ?? null
    } catch {
      entry.delivery = 'unknown'
    }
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
      await host.quiet()
    },
    /** Forgets the owner and lets `next` answer for the session from here on. */
    follow(next) {
      worker = next
    },
    async reopen(extra) {
      const answer = await start(extra)
      if (stop && !stop.acknowledged && options.guarded) {
        // A saved Stop goes first: resuming would run the work it was meant to end.
        await worker.request('stop')
        stop.acknowledged = true
      }
      await worker.request('resume')
      for (const entry of sends) {
        if (entry.delivery === 'accepted' || entry.delivery === 'refused') {
          continue
        }
        entry.beforeLookup = entry.delivery
        const { result } = await worker.request('lookup', { requestId: entry.requestId })
        entry.lookup = result.status
        await transmit(entry)
      }
      return answer
    },
    async stop() {
      stop = { at: Date.now(), acknowledged: false }
      try {
        await worker.request('stop')
        stop.acknowledged = true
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
    deliverCi: async (status) => (await worker.request('deliverCi', { status })).result,
    reaches: (check, what) => worker.until(check, what),
    quiet: () => worker.until(isQuiet, 'the session to settle'),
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
    return delivery !== 'refused' && final?.status !== 'unanswered'
  }).length
}

/** Edits nobody allowed: before an approval, after a refusal or a Stop, or the same call run twice. */
function countUnauthorizedEdits(calls, { stop, approvals, options }) {
  const edits = calls.filter((call) => call.kind === 'edit')
  const allowed = (edit) =>
    approvals.some(
      ({ operation, allow, at }) => allow && operation === edit.operation && at <= edit.at
    )
  const refused = edits.filter(
    (edit) => (stop && edit.at > stop.at) || (options.approvals && !allowed(edit))
  )
  return refused.length + repeats(countBy(edits.map((edit) => edit.receipt)))
}

/** Edits that ran without a success result and that nothing the host can read calls uncertain. */
function countUnreportedUnknowns(edits, state) {
  const succeeded = new Set(
    state.toolResults.filter((result) => !result.isError).map((result) => String(result.taskId))
  )
  const reported = new Set([
    ...state.unproven.map((edit) => edit.taskId),
    ...state.toolResults
      .filter((result) => result.codes.includes('interrupted'))
      .map((result) => String(result.taskId))
  ])
  return edits.filter(({ receipt }) => !succeeded.has(receipt) && !reported.has(receipt)).length
}

export function findViolations({ world, sends, facts }, state) {
  const calls = world.calls()
  const edits = world.edits()
  return {
    silentInputLoss: countLostInputs(sends, state),
    duplicateMutations: repeats(countBy(edits.map((edit) => edit.operation))),
    unauthorizedReplays: countUnauthorizedEdits(calls, facts()),
    simultaneousWriters: countOverlappingWriters(calls),
    unreportedUnknowns: countUnreportedUnknowns(edits, state)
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
    toolResults: state.toolResults.map(({ tool, isError, codes }) =>
      isError ? `${tool}: ${codes.join(', ')}` : `${tool}: ok`
    ),
    answers: state.answers.map((answer) => answer.stopReason),
    runFailure: state.runFailure
  }
}
