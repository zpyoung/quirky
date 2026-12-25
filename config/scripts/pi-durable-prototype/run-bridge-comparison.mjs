import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { closeProviderTimelineRigs } from '../../../src/main/native-chat/agent-session-timeline/provider-timeline-assembler-test-support.ts'
import { gradeCapabilities, readDocumentedCapabilities } from './bridge-capabilities.mjs'
import { openExternalWorld } from '../../../plugins/pi-durable/worker/external-world.mjs'
import { openNarrowSessionAdapter } from './narrow-session-adapter.mjs'
import { openQuirkyAcpHost } from './quirky-acp-host.mjs'

const { values: options } = parseArgs({ options: { out: { type: 'string' } } })
const DECISION = new URL('../../../docs/reference/pi-durable-decision.md', import.meta.url)
const CI_PLAN = 'plan: ci:main'
const EDIT_PLAN = 'plan: edit:x'
const ACP_SESSION = 'durable-session-1'
const directories = []

async function eventually(read, check, what) {
  const deadline = Date.now() + 15_000
  let value
  while (Date.now() < deadline) {
    value = await read()
    if (check(value)) {
      return value
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(value)}`)
}

async function openWorld() {
  const directory = await mkdtemp(join(tmpdir(), 'pi-durable-bridge-'))
  directories.push(directory)
  return { directory, world: openExternalWorld(directory) }
}
const openAcp = async (settings) => {
  const { directory, world } = await openWorld()
  return { world, host: await openQuirkyAcpHost(directory, { guarded: true, ...settings }) }
}
const openNarrow = async (settings) => {
  const { directory, world } = await openWorld()
  return { world, host: openNarrowSessionAdapter(directory, { guarded: true, ...settings }) }
}

const isParked = (tool) => (state) =>
  state.live.some((task) => task.tool === tool && task.state === 'sleeping')
const isCancelled = (world) => world.builds().some((build) => build.event === 'cancelled')
const stateOf = (host) => () => host.extension('_quirky/state', {})
const receiptOf = (host, requestId) => host.extension('_quirky/receipt', { requestId })
const texts = (rows) =>
  rows
    .filter(({ body }) => body.kind === 'message' && body.role === 'assistant')
    .flatMap(({ body }) => body.blocks.map((block) => block.text))
const toolRows = (rows) =>
  rows.filter(({ body }) => body.kind === 'tool-call').map(({ body }) => body.name)

const isHeld = (calls) => calls.some(({ kind }) => kind === 'held')
const isRunning = (pid) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}
const hasExited = (events) => events.some(({ type }) => type === 'ended')

/** Kills the agent at `point` of one ordinary send and reads what Quirky recorded about it. */
async function crashDuringAcpSend(point) {
  const { host, world } = await openAcp()
  await host.start({ hold: { point } })
  await host.send('client-1', CI_PLAN)
  await eventually(async () => world.calls(), isHeld, `the agent to reach ${point}`)
  host.killAgent()
  await eventually(async () => host.lifecycle, hasExited, 'the exit')
  const [settled] = host.settled
  const historyWindow = await host.history()
  await host.start({ sessionId: ACP_SESSION })
  const { saved } = await host.extension('_quirky/state', {})
  const facts = {
    quirkySays: settled ? (settled.state ?? 'accepted') : 'nothing',
    agentSaved: saved > 0,
    historyWindow
  }
  return { host, facts }
}

/** A message whose answer was lost with the process: what each path can say about it afterwards. */
async function compareReceipts() {
  const hold = { point: 'input:before-acknowledgement' }
  const unsaved = await crashDuringAcpSend('input:before-commit')
  await unsaved.host.close()
  const { host, facts } = await crashDuringAcpSend('model:requested')
  const byClientId = await receiptOf(host, 'client-1')
  await host.extension('_quirky/submit', { requestId: 'client-2', text: 'Second message' })
  const byPrivateId = await receiptOf(host, 'client-2')
  const never = await receiptOf(host, 'client-never-sent')
  await host.close()

  const narrow = (await openNarrow()).host
  await narrow.acquire({ hold })
  const lost = narrow.dispatch({ clientMessageId: 'client-1', text: CI_PLAN })
  await narrow.held(hold.point)
  await narrow.kill()
  const atCrash = await lost
  await narrow.acquire()
  await narrow.open()
  const submission = (clientMessageId) => ({ clientMessageId, dispatchState: 'unknown' })
  const reconciled = await narrow.reconcile([
    submission('client-1'),
    submission('client-never-sent')
  ])
  const conflict = await narrow.dispatch({ clientMessageId: 'client-1', text: 'Something else' })
  await narrow.kill()

  return {
    acp: {
      killedBeforeSaving: unsaved.facts,
      killedAfterSaving: facts,
      foundByQuirkyId: byClientId.status !== 'absent'
    },
    privateRequests: { byPrivateId: byPrivateId.status, neverSent: never.status },
    narrow: {
      atCrash: atCrash.state,
      reconciled: reconciled.map(({ outcome }) => outcome),
      reusedIdForOtherText: conflict.state
    }
  }
}

/** Reopening while CI is parked, then the result arriving with no new message from a person. */
async function compareLoad() {
  const { host } = await openAcp()
  await host.start()
  await host.send('client-1', CI_PLAN)
  await eventually(stateOf(host), isParked('run_ci'), 'the CI wait')
  host.killAgent()
  await eventually(async () => host.lifecycle, hasExited, 'the exit')
  const opened = await host.start({ sessionId: ACP_SESSION })
  const survived = await eventually(stateOf(host), isParked('run_ci'), 'the CI wait to survive')
  const holdsTurn = host.adapter.holdsDispatch('session-timeline')
  await host.extension('_quirky/ci', { status: 'passed' })
  await eventually(stateOf(host), (state) => state.live.length === 0, 'the run to end')
  const rows = await host.journal()
  const lastTurn = rows.findLast(({ body }) => body.kind === 'turn')?.body
  await host.close()

  const narrow = (await openNarrow()).host
  await narrow.acquire()
  await narrow.dispatch({ clientMessageId: 'client-1', text: CI_PLAN })
  await narrow.until(isParked('run_ci'), 'the CI wait')
  await narrow.kill()
  await narrow.acquire()
  await narrow.open()
  const reopened = await narrow.state()
  await narrow.deliverCi('passed')
  const ended = await narrow.until((state) => state.live.length === 0, 'the run to end')
  await narrow.kill()
  return {
    acp: {
      sessionReopened: opened.link.handle.nativeId === ACP_SESSION,
      runningTurnKnownAfterLoad: holdsTurn,
      lateAnswerShown: texts(rows).some((text) => text.includes('Finished after')),
      turnStateShown: lastTurn?.state ?? null
    },
    privateRequests: { runningWorkKnownAfterLoad: survived.live.length > 0 },
    narrow: {
      runningWorkKnownAfterLoad: reopened.live.length > 0,
      lateAnswerRead: ended.answers.at(-1).text.includes('Finished after')
    }
  }
}

/** A second message while the first waits for CI: does the wait survive it? */
async function compareSteering() {
  const { host, world } = await openAcp()
  await host.start()
  await host.send('client-1', CI_PLAN)
  await eventually(stateOf(host), isParked('run_ci'), 'the CI wait')
  await host.send('client-2', 'Use the other branch')
  await eventually(
    async () => host.settled,
    (all) => all.some(({ clientMessageId }) => clientMessageId === 'client-2'),
    'the steer to settle'
  )
  const acp = { ciCancelled: isCancelled(world) }
  await host.close()

  const extended = await openAcp()
  await extended.host.start()
  await extended.host.send('client-1', CI_PLAN)
  await eventually(stateOf(extended.host), isParked('run_ci'), 'the CI wait')
  const steer = { requestId: 'client-2', text: 'Use the other branch', whenBusy: 'steer' }
  await extended.host.extension('_quirky/submit', steer)
  const privateRequests = {
    ciCancelled: isCancelled(extended.world),
    queued: (await extended.host.extension('_quirky/state', {})).queued.length
  }
  await extended.host.close()

  const narrow = await openNarrow()
  await narrow.host.acquire()
  await narrow.host.dispatch({ clientMessageId: 'client-1', text: CI_PLAN })
  await narrow.host.until(isParked('run_ci'), 'the CI wait')
  const outcome = await narrow.host.dispatch({
    clientMessageId: 'client-2',
    text: steer.text,
    steer: true
  })
  const queued = (await narrow.host.state()).queued.length
  await narrow.host.deliverCi('passed')
  const ended = await narrow.host.until((state) => state.live.length === 0, 'the run to end')
  await narrow.host.kill()
  return {
    acp,
    privateRequests,
    narrow: {
      ciCancelled: isCancelled(narrow.world),
      outcome: outcome.state,
      queued,
      bothMessagesInOneRun: ended.userTexts.length === 2 && ended.answers.length === 2
    }
  }
}

async function compareCancellation() {
  const { host, world } = await openAcp()
  await host.start()
  await host.send('client-1', CI_PLAN)
  await eventually(stateOf(host), isParked('run_ci'), 'the CI wait')
  const agent = host.pid()
  const stoppedAt = Date.now()
  const stopped = await host.cancel()
  const after = await eventually(stateOf(host), (state) => state.live.length === 0, 'the stop')
  const runningAfterCancel = isRunning(agent)
  await host.endStoppedSession(stoppedAt)
  const acp = {
    cancelled: stopped.cancelled,
    ciCancelled: isCancelled(world),
    workLeft: after.live.length,
    runningAfterCancel,
    runningAfterStop: isRunning(agent)
  }
  await host.close()

  const extended = await openAcp()
  await extended.host.start()
  await extended.host.send('client-1', CI_PLAN)
  await eventually(stateOf(extended.host), isParked('run_ci'), 'the CI wait')
  await extended.host.extension('_quirky/stop', {})
  const left = (await extended.host.extension('_quirky/state', {})).live.length
  await eventually(
    async () => extended.host.adapter.holdsDispatch('session-timeline'),
    (holds) => !holds,
    "Quirky's turn to end"
  )
  await extended.host.extension('_quirky/submit', { requestId: 'client-2', text: 'Carry on' })
  const carriedOn = await eventually(
    () => receiptOf(extended.host, 'client-2'),
    ({ status }) => status === 'done',
    'the next message to be answered'
  )
  const privateRequests = {
    ciCancelled: isCancelled(extended.world),
    workLeft: left,
    sameProcessTakesNextMessage: carriedOn.status === 'done'
  }
  await extended.host.close()

  const narrow = await openNarrow()
  await narrow.host.acquire()
  await narrow.host.dispatch({ clientMessageId: 'client-1', text: CI_PLAN })
  await narrow.host.until(isParked('run_ci'), 'the CI wait')
  await narrow.host.cancelTurn()
  const ended = await narrow.host.state()
  const next = await narrow.host.dispatch({ clientMessageId: 'client-2', text: 'Carry on' })
  await narrow.host.kill()
  return {
    acp,
    privateRequests,
    narrow: {
      ciCancelled: isCancelled(narrow.world),
      workLeft: ended.live.length,
      sameProcessTakesNextMessage: next.state === 'accepted'
    }
  }
}

/** An approval that was open when the process died. */
async function compareParkedApproval() {
  const { host, world } = await openAcp({ approvals: true })
  await host.start()
  await host.send('client-1', EDIT_PLAN)
  const isOpen = (rows) => rows.some(({ body }) => body.kind === 'approval')
  await eventually(host.journal, isOpen, 'the approval card')
  host.killAgent()
  await eventually(async () => host.lifecycle, hasExited, 'the exit')
  const cardsBefore = (await host.journal()).filter(({ body }) => body.kind === 'approval').length
  const repliesBefore = host.permissionReplies.length
  await host.start({ sessionId: ACP_SESSION })
  const answered = async () => host.permissionReplies.slice(repliesBefore)
  const repliesAfterReopen = await eventually(
    answered,
    (replies) => replies.length > 0,
    'Quirky to answer the question asked again'
  )
  const cardsAfter = (await host.journal()).filter(({ body }) => body.kind === 'approval').length
  const { approvals } = await host.extension('_quirky/state', {})
  await host.extension('_quirky/approve', { ...approvals[0], allow: true })
  await eventually(stateOf(host), (state) => state.live.length === 0, 'the approved edit')
  const edited = world.edits().length
  await host.close()

  const narrow = await openNarrow({ approvals: true })
  await narrow.host.acquire()
  await narrow.host.dispatch({ clientMessageId: 'client-1', text: EDIT_PLAN })
  await narrow.host.until(isParked('apply_edit'), 'the approval')
  await narrow.host.kill()
  await narrow.host.acquire()
  await narrow.host.open()
  await narrow.host.until(isParked('apply_edit'), 'the approval to survive')
  const pending = await narrow.host.pendingApprovals()
  await narrow.host.answerPrompt({ ...pending[0], allow: true })
  await narrow.host.until((state) => state.live.length === 0, 'the approved edit')
  await narrow.host.kill()
  return {
    acp: {
      repliesAfterReopen,
      newCardAfterReopen: cardsAfter > cardsBefore
    },
    privateRequests: { listed: approvals.length, editsAfterApproval: edited },
    narrow: { listed: pending.length, editsAfterApproval: narrow.world.edits().length }
  }
}

/** A child conversation that waits for CI: which of its tasks does each path show? */
async function compareTelemetry() {
  const plan = 'plan: delegate:ci:main'
  const { host } = await openAcp()
  await host.start()
  await host.send('client-1', plan)
  const parked = await eventually(stateOf(host), isParked('run_ci'), 'the child CI wait')
  const rows = await host.journal()
  const acp = {
    toolRows: toolRows(rows),
    childRows: rows.filter(({ body }) => body.kind.includes('subagent')).length,
    parkedShown: JSON.stringify(rows).includes('sleeping'),
    taskStops: host.taskStops() ?? null
  }
  await host.close()

  const narrow = (await openNarrow()).host
  await narrow.acquire()
  await narrow.dispatch({ clientMessageId: 'client-1', text: plan })
  const state = await narrow.until(isParked('run_ci'), 'the child CI wait')
  await narrow.kill()
  const summary = ({ live }) => live.map((task) => `${task.tool ?? task.kind}: ${task.state}`)
  return {
    acp,
    privateRequests: { tasks: summary(parked) },
    narrow: { tasks: summary(state) }
  }
}

const observed = {
  receipts: await compareReceipts(),
  load: await compareLoad(),
  steering: await compareSteering(),
  cancellation: await compareCancellation(),
  parkedApproval: await compareParkedApproval(),
  telemetry: await compareTelemetry()
}
await closeProviderTimelineRigs()
await Promise.all(directories.map((path) => rm(path, { recursive: true, force: true })))

const capabilities = gradeCapabilities(observed)
const documented = readDocumentedCapabilities(await readFile(DECISION, 'utf8'))
const passed = isDeepStrictEqual(documented, capabilities)
console.table(capabilities)
if (!passed) {
  console.error('The decision document grades these paths differently:')
  console.table(documented)
}
if (options.out) {
  await mkdir(dirname(options.out), { recursive: true })
  const report = { passed, node: process.version, capabilities, observed }
  await writeFile(options.out, `${JSON.stringify(report, null, 2)}\n`)
}
process.exitCode = passed ? 0 : 1
