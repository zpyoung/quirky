import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { doesNotWork, hookGap, works } from './check-outcomes.mjs'
import { toolResults, writeFiles } from './local-edit-checks.mjs'
import { readProbeLog } from './probe-run.mjs'

const countIn = (value, text) => JSON.stringify(value ?? null).split(text).length - 1
const hookNames = (log) => log.filter(({ type }) => type === 'hook').map(({ name }) => name)
const countHook = (log, hook) => hookNames(log).filter((name) => name === hook).length

const START_CONTEXT = {
  message: 'probe-added-message',
  systemPrompt: 'probe-added-system-prompt'
}

const beforeStartContext = {
  id: 'before-start-context',
  title: 'Context before a run',
  model: 'stand-in',
  async run(context) {
    const { projectDir, logFile } = context.workspace
    writeFiles(projectDir, { 'note.txt': 'note\n' })
    const standin = await context.startStandin(({ index }) =>
      index === 0
        ? { toolCalls: [{ name: 'read', input: { path: 'note.txt' } }] }
        : { text: 'done' }
    )
    const config = { observeHooks: true, startContext: START_CONTEXT }
    const piBolt = await context.startPiBolt({ standin, config })
    await piBolt.prompt('probe-user-prompt')

    const log = readProbeLog(logFile)
    const gap = hookGap(log, ['before_agent_start'])
    if (gap) {
      return gap
    }
    if (countHook(log, 'before_agent_start') !== 1) {
      return doesNotWork('the hook runs once per prompt, not once per request', 'it ran again')
    }
    const [first, second] = standin.requests
    if (countIn(first?.body.messages, 'probe-user-prompt') !== 1) {
      return doesNotWork("the user's own message is still sent", 'it was missing or repeated')
    }
    if ([first, second].some((sent) => countIn(sent?.body.messages, START_CONTEXT.message) !== 1)) {
      return doesNotWork(
        'the added message is in every request of the run, once',
        'it was missing or repeated'
      )
    }
    return [first, second].every(
      (sent) => countIn(sent?.body.system, START_CONTEXT.systemPrompt) === 1
    )
      ? works()
      : doesNotWork(
          'the added system prompt is in every request of the run, once',
          'it was missing or repeated'
        )
  }
}

const CONTINUATION = 'probe-continuation'

const oneContinuation = {
  id: 'one-continuation',
  title: 'One continuation before settling',
  model: 'stand-in',
  async run(context) {
    const standin = await context.startStandin(() => ({ text: 'done' }))
    const config = { observeHooks: true, continueOnce: CONTINUATION }
    const piBolt = await context.startPiBolt({ standin, config })
    const { events } = await piBolt.prompt('hello')
    // the prompt after it shows that nothing was still queued
    await piBolt.prompt('again')

    const log = readProbeLog(context.workspace.logFile)
    const gap = hookGap(log, ['agent_before_settle'])
    if (gap) {
      return gap
    }
    if (standin.requests.length !== 3) {
      return doesNotWork(
        'asking once to continue makes one more request',
        `${standin.requests.length - 2} more were made`
      )
    }
    if (standin.requests.slice(1).some(({ body }) => countIn(body.messages, CONTINUATION) !== 1)) {
      return doesNotWork(
        'the added instruction reaches the model once',
        'it was missing or repeated'
      )
    }
    const settled = events.filter(({ type }) => type === 'agent_settled').length
    // a build without the agent_settled hook can still continue, and settled-order reports the gap
    return settled === 1 && [0, 2].includes(countHook(log, 'agent_settled'))
      ? works()
      : doesNotWork('the run settles once, after the continuation', 'it settled at another time')
  }
}

const isAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function until(condition, limitMs) {
  const deadline = Date.now() + limitMs
  while (!condition()) {
    if (Date.now() > deadline) {
      return false
    }
    await delay(20)
  }
  return true
}

const SHELL_COMMAND = 'echo $$ > pid.txt; echo started; sleep 20; echo late > late.txt'

const cancellation = {
  id: 'cancellation',
  title: 'Cancellation',
  model: 'stand-in',
  async run(context) {
    const { projectDir, logFile } = context.workspace
    const pidFile = path.join(projectDir, 'pid.txt')
    let releaseReply
    const held = new Promise((resolve) => {
      releaseReply = resolve
    })
    const replies = [
      () => held.then(() => ({ text: 'too late' })),
      () => ({ toolCalls: [{ id: 'shell', name: 'bash', input: { command: SHELL_COMMAND } }] })
    ]
    const standin = await context.startStandin(
      ({ index }) => replies[index]?.() ?? { text: 'after' }
    )
    const piBolt = await context.startPiBolt({ standin, config: { observeHooks: true } })

    const reply = piBolt.prompt('cancel while the model answers')
    await until(() => standin.requests.length === 1, 10_000)
    await piBolt.request({ type: 'abort' })
    const duringReply = await reply
    releaseReply()

    const tool = piBolt.prompt('cancel while a command runs')
    await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').endsWith('\n'), 10_000)
    await piBolt.request({ type: 'abort' })
    const duringTool = await tool
    const shellPid = Number(readFileSync(pidFile, 'utf8'))
    const stopped = await until(() => !isAlive(shellPid), 2000)
    const requestsBefore = standin.requests.length
    const logBefore = readProbeLog(logFile)
    await piBolt.prompt('carry on')

    const gap = hookGap(logBefore, ['agent_settled'])
    if (gap) {
      return gap
    }
    if (requestsBefore !== 2) {
      return doesNotWork('a cancelled run asks the model nothing more', 'it made another request')
    }
    if (!stopped || existsSync(path.join(projectDir, 'late.txt'))) {
      return doesNotWork('cancelling stops the running command', 'the command kept running')
    }
    const ended = duringTool.events.filter(({ type }) => type === 'tool_execution_end')
    if (ended.length !== 1 || ended[0].toolCallId !== 'shell' || !ended[0].isError) {
      return doesNotWork(
        'the cancelled call completes once, as an error',
        'its completion event was missing, repeated or successful'
      )
    }
    const settled = logBefore.filter(({ name }) => name === 'agent_settled')
    const overRpc = [duringReply, duringTool].map(({ events }) => events.at(-1))
    if (
      settled.length !== 2 ||
      !settled.every(({ aborted }) => aborted) ||
      !overRpc.every(({ type, aborted }) => type === 'agent_settled' && aborted)
    ) {
      return doesNotWork(
        'each cancelled run settles once and says it was cancelled',
        'it settled at another time or without saying so'
      )
    }
    if (countHook(logBefore, 'agent_before_settle') > 0) {
      return doesNotWork(
        'a cancelled run offers no chance to continue',
        'agent_before_settle still ran'
      )
    }
    return standin.requests.length === 3
      ? works()
      : doesNotWork('the chat goes on after a cancelled run', 'the next message was not sent')
  }
}

const settledOrder = {
  id: 'settled-order',
  title: 'Final settled event',
  model: 'stand-in',
  async run(context) {
    let answerFirst
    const followUpQueued = new Promise((resolve) => {
      answerFirst = resolve
    })
    const replies = [
      () => ({ status: 529, errorType: 'overloaded_error', message: 'Overloaded' }),
      () => followUpQueued.then(() => ({ text: 'answer' }))
    ]
    const standin = await context.startStandin(
      ({ index }) => replies[index]?.() ?? { text: 'follow-up answer' }
    )
    const piBolt = await context.startPiBolt({
      standin,
      config: { observeHooks: true },
      settings: { retry: { baseDelayMs: 10 } }
    })
    const run = piBolt.prompt('hello')
    await until(() => standin.requests.length === 2, 10_000)
    await piBolt.request({ type: 'follow_up', message: 'probe-follow-up' })
    answerFirst()
    const { events } = await run
    // an event after the settled one would arrive before this answer
    await piBolt.request({ type: 'get_state' })
    const late = piBolt.events.slice(piBolt.events.indexOf(events.at(-1)) + 1)

    const log = readProbeLog(context.workspace.logFile)
    const gap = hookGap(log, ['agent_end', 'agent_settled'])
    if (gap) {
      return gap
    }
    if (standin.requests.length !== 3) {
      return doesNotWork(
        'a retry and a queued message both run before the chat settles',
        `${standin.requests.length} of 3 requests were made`
      )
    }
    const names = hookNames(log)
    if (names.filter((name) => name === 'agent_end').length < 2) {
      return doesNotWork(
        'agent_end marks each run, so it can come before the work is done',
        'it came only once'
      )
    }
    // a build without agent_before_settle can still settle in order
    const last = names.filter((name) => name !== 'agent_before_settle').slice(-2)
    if (
      last.join() !== 'agent_end,agent_settled' ||
      names.at(-1) !== 'agent_settled' ||
      countHook(log, 'agent_settled') !== 1
    ) {
      return doesNotWork(
        'the last hook is one agent_settled, after the last agent_end',
        'they ran in another order or number'
      )
    }
    const settled = events.filter(({ type }) => type === 'agent_settled').length
    return settled === 1 && late.every(({ type }) => !/^(?:agent|turn|message|tool)_/.test(type))
      ? works()
      : doesNotWork(
          'agent_settled is the last RPC event of the run, once',
          'it repeated or more followed'
        )
  }
}

const processRestart = {
  id: 'process-restart',
  title: 'Process restart',
  model: 'stand-in',
  async run(context) {
    const { projectDir, logFile } = context.workspace
    writeFiles(projectDir, { 'note.txt': 'probe-file-text' })
    const replies = [
      { toolCalls: [{ id: 'read', name: 'read', input: { path: 'note.txt' } }] },
      { text: 'probe-first-reply' }
    ]
    const standin = await context.startStandin(({ index }) => replies[index] ?? { text: 'done' })
    const config = { observeHooks: true }
    const first = await context.startPiBolt({ standin, config })
    await first.prompt('probe-first-prompt')
    const { sessionFile, sessionId } = await first.request({ type: 'get_state' })
    // killed, not closed, so only what was already saved can come back
    process.kill(first.pid, 'SIGKILL')
    await first.exited
    const startedBefore = readProbeLog(logFile).length

    const second = await context.startPiBolt({
      standin,
      config,
      args: ['--session', sessionFile]
    })
    const reopened = await second.request({ type: 'get_state' })
    await second.prompt('probe-second-prompt')

    if (reopened.sessionId !== sessionId) {
      return doesNotWork('the same session reopens', 'another session was opened')
    }
    const request = standin.requests.at(-1)
    const kept = ['probe-first-prompt', 'probe-first-reply', 'probe-second-prompt']
    if (
      kept.some((text) => countIn(request.body.messages, text) !== 1) ||
      toolResults(request).filter((result) => result.tool_use_id === 'read').length !== 1
    ) {
      return doesNotWork(
        'the whole chat comes back once after the process is killed',
        'a message or tool result was missing or repeated'
      )
    }
    const log = readProbeLog(logFile).slice(startedBefore)
    return hookGap(log, ['session_start']) ?? works()
  }
}

export const localTurnChecks = [
  processRestart,
  beforeStartContext,
  oneContinuation,
  cancellation,
  settledOrder
]
