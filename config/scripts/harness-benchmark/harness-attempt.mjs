import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { NO_COST } from './arms/harness-arm.mjs'
import { CheckError } from './check-process.mjs'
import {
  exposureInFeedback,
  exposureInText,
  findHiddenCheckExposure
} from './hidden-check-exposure.mjs'
import { failureReason, runIndependentCheck, runPublicCheck } from './independent-check.mjs'
import { watchForTraces } from './sign-in-folder-traces.mjs'
import { copySnapshot } from './task-snapshot.mjs'
import { programFolder, writeConfinedLauncher } from './worker-confinement.mjs'
import { workerEnvironment } from './worker-environment.mjs'

const followUpPrompt = (feedback) =>
  `I ran \`checks/public.mjs\` on your work and it failed:\n\n${feedback}\n\nPlease fix this.`

const CANCELED = { status: 'canceled', reason: 'operator-canceled' }
const EXPOSED = { status: 'failed', reason: 'hidden-check-exposed' }

/** Settles with the turn, or with why it was cut short. */
async function runTurn(session, prompt, { timeoutMs, signal }) {
  if (signal.aborted) {
    return CANCELED
  }
  let timer
  let onAbort
  const cutShort = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ status: 'timed-out', reason: 'attempt-timeout' }), timeoutMs)
    onAbort = () => resolve(CANCELED)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  const turn = session
    .turn(prompt)
    .then(({ failure }) => (failure ? { status: 'failed', reason: failure } : null))
  try {
    return await Promise.race([cutShort, turn])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  }
}

/**
 * Lets the worker finish, returning a failed public check to it as a person would. What a check
 * prints is partly the worker's own output, so it goes back only when it repeats no hidden check.
 */
async function workThroughTask(
  session,
  { task, budget, judge, workspace, snapshot, scoring, signal }
) {
  let workedMs = 0
  let followUps = 0
  let firstPass = null
  let prompt = task.prompt
  let ended = null
  while (prompt !== null && !ended) {
    const startedAt = performance.now()
    ended = await runTurn(session, prompt, { timeoutMs: budget.timeoutMs - workedMs, signal })
    workedMs += performance.now() - startedAt
    prompt = null
    if (!ended) {
      firstPass ??= await judge()
      const { passed, feedback } = await runPublicCheck(task, { workspace, scoring })
      const exposure = await exposureInFeedback(task, feedback, { snapshot })
      if (exposure.length > 0) {
        ended = EXPOSED
      } else if (!passed && followUps < budget.maxFollowUps) {
        followUps += 1
        prompt = followUpPrompt(feedback)
      }
    }
  }
  return { ended, firstPass, followUps, elapsedMs: Math.round(workedMs) }
}

const NOTHING_USED = { cost: NO_COST, usage: null, modelsServed: [], humanRequests: 0 }
const NOTHING_DONE = { ended: null, firstPass: null, followUps: 0, elapsedMs: null }

async function isExposed(task, { session, workspace }) {
  const left = await findHiddenCheckExposure(task, {
    workspace,
    prompts: [],
    environment: {},
    args: []
  })
  return left.length > 0 || exposureInText(task, session.transcript()).length > 0
}

/**
 * Runs one attempt in a folder of its own and judges the result from outside it.
 *
 * @returns {Promise<object>} The outcome fields of a run record.
 */
export async function runAttempt({ task, prepared, repetition, budget, runner, signal }) {
  const { adapter, selection, prices, signInFolder } = prepared
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'harness-attempt-')))
  const workspace = path.join(root, 'workspace')
  const folder = path.join(root, 'session')
  const temporary = path.join(root, 'tmp')
  const snapshot = runner.snapshots.get(task.taskId)
  const { scoring, hidden } = runner
  const startedAt = new Date().toISOString()
  let session = null
  let removeTraces = async () => {}
  let work = NOTHING_DONE
  let final = null
  let failure = null

  const judge = () => runIndependentCheck(task, { workspace, snapshot, scoring })

  try {
    await copySnapshot(snapshot, workspace)
    await Promise.all([mkdir(folder), mkdir(temporary)])
    if (signInFolder) {
      removeTraces = await watchForTraces(signInFolder, adapter.traceFolders ?? [])
    }
    const context = {
      workspace,
      folder,
      selection,
      signInFolder,
      prices,
      tools: task.allowedTools,
      maxCostUsd: budget.maxCostUsd,
      ...(adapter.evidence === 'synthetic'
        ? { script: { taskId: task.taskId, repetition, edits: task.standinEdits } }
        : {})
    }
    const planned = adapter.plan(context)
    const environment = workerEnvironment({
      hidden,
      added: { TMPDIR: temporary, ...planned.environment }
    })
    const exposure = await findHiddenCheckExposure(task, {
      workspace,
      prompts: [task.prompt],
      environment,
      args: planned.args
    })
    if (exposure.length > 0) {
      throw new Error(`${task.taskId} would show a worker its hidden checks: ${exposure[0]}`)
    }
    const command =
      runner.confinement === 'none'
        ? prepared.binary
        : await writeConfinedLauncher(prepared.binary, {
            folder: root,
            hidden,
            readable: [
              programFolder(prepared.binary),
              programFolder(await realpath(process.execPath)),
              ...(adapter.homeFolders ?? []).map((name) => path.join(homedir(), name))
            ],
            writable: [workspace, folder, temporary, ...(signInFolder ? [signInFolder] : [])]
          })
    try {
      session = await adapter.open({ ...context, command, environment })
    } catch {
      failure = { status: 'failed', reason: 'harness-start-failed' }
    }
    if (session) {
      work = await workThroughTask(session, {
        task,
        budget,
        judge,
        workspace,
        snapshot,
        scoring,
        signal
      })
      await session.stop()
      if (await isExposed(task, { session, workspace })) {
        failure = EXPOSED
      }
      failure ??= work.ended
      final = failure ? null : await judge()
    }
  } catch (error) {
    if (!(error instanceof CheckError)) {
      throw error
    }
    failure = { status: 'failed', reason: 'check-error' }
  } finally {
    await session?.stop()
    await removeTraces()
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }

  const { cost, usage, modelsServed, humanRequests } = session?.totals() ?? NOTHING_USED
  return {
    status: failure?.status ?? 'completed',
    reason: failure?.reason ?? failureReason(final),
    firstPass: work.firstPass,
    final,
    interventions: { followUps: work.followUps, humanRequests },
    modelsServed,
    usage,
    cost,
    observation: { startedAt, elapsedMs: work.elapsedMs }
  }
}
