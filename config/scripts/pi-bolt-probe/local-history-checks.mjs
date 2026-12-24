import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { doesNotWork, hookGap, works } from './check-outcomes.mjs'
import { BRANCH_COMMAND } from './local-hooks.mjs'
import { readProbeLog } from './probe-run.mjs'

const KEPT = ['probe-kept-prompt', 'probe-kept-reply']
const ABANDONED = ['probe-abandoned-prompt', 'probe-abandoned-reply']
const NEXT_PROMPT = 'probe-next-prompt'
const BRANCH_CONFIG = { branchCommand: true }

/** Holds a two-turn chat, whose second turn writes a file, then returns it to the first turn. */
async function chatThenBranchBack(context) {
  const replies = [
    { text: KEPT[1] },
    { toolCalls: [{ name: 'write', input: { path: 'later.txt', content: 'written later\n' } }] },
    { text: ABANDONED[1] }
  ]
  const standin = await context.startStandin(({ index }) => replies[index] ?? { text: 'done' })
  const piBolt = await context.startPiBolt({ standin, config: BRANCH_CONFIG })
  await piBolt.prompt(KEPT[0])
  const { leafId } = await piBolt.request({ type: 'get_entries' })
  await piBolt.prompt(ABANDONED[0])
  await piBolt.prompt(`/${BRANCH_COMMAND} ${leafId}`)
  return { standin, piBolt }
}

/** What is wrong with the history in the request made for the next prompt, or null. */
function historyProblem(request) {
  const sent = JSON.stringify(request?.body.messages ?? [])
  if (!sent.includes(NEXT_PROMPT)) {
    return 'the next message never reached the model'
  }
  if (ABANDONED.some((text) => sent.includes(text))) {
    return 'the abandoned messages were still sent to the model'
  }
  return KEPT.every((text) => sent.includes(text))
    ? null
    : 'the messages before the chosen point were lost'
}

const fileStayed = (projectDir) => {
  const file = path.join(projectDir, 'later.txt')
  return existsSync(file) && readFileSync(file, 'utf8') === 'written later\n'
}

const branchBack = {
  id: 'branch-back',
  title: 'Branch back',
  model: 'stand-in',
  async run(context) {
    const { standin, piBolt } = await chatThenBranchBack(context)
    await piBolt.prompt(NEXT_PROMPT)

    const problem = historyProblem(standin.requests.at(-1))
    if (problem) {
      return doesNotWork('the chat continues from the earlier point', problem)
    }
    return fileStayed(context.workspace.projectDir)
      ? works()
      : doesNotWork(
          'files stay as they are when the chat goes back',
          'the file written after the chosen point was removed or changed'
        )
  }
}

const closeAndReopen = {
  id: 'close-and-reopen',
  title: 'Close and reopen',
  model: 'stand-in',
  async run(context) {
    const { standin, piBolt } = await chatThenBranchBack(context)
    const { sessionFile } = await piBolt.request({ type: 'get_state' })
    await piBolt.stop()
    const reopened = await context.startPiBolt({
      standin,
      config: BRANCH_CONFIG,
      args: ['--session', sessionFile]
    })
    await reopened.prompt(NEXT_PROMPT)

    const problem = historyProblem(standin.requests.at(-1))
    return problem
      ? doesNotWork(
          'a chat closed right after branching back reopens at the chosen point',
          `after reopening, ${problem}`
        )
      : works()
  }
}

const ADDED = {
  beta: 'context-management-2025-06-27',
  body: {
    context_management: {
      edits: [
        {
          type: 'clear_tool_uses_20250919',
          trigger: { type: 'input_tokens', value: 12_345 },
          keep: { type: 'tool_uses', value: 2 }
        }
      ]
    }
  }
}

const changeRequest = {
  id: 'change-request',
  title: 'Change a request',
  model: 'stand-in',
  async run(context) {
    const standin = await context.startStandin(() => ({ text: 'done' }))
    const piBolt = await context.startPiBolt({
      standin,
      config: { observeHooks: true, addToRequest: ADDED }
    })
    await piBolt.prompt('hello')

    const [request] = standin.requests
    if (!request) {
      return doesNotWork('a request reaches the model', 'none arrived')
    }
    const log = readProbeLog(context.workspace.logFile)
    const gap = hookGap(log, ['before_provider_request'])
    if (gap) {
      return gap
    }
    if (!isDeepStrictEqual(request.body.context_management, ADDED.body.context_management)) {
      return doesNotWork(
        'the added request option arrives exactly as set',
        'it was missing or different'
      )
    }
    const set = log.find((entry) => entry.type === 'set-betas')
    return set && request.headers['anthropic-beta'] === set.betas.join(',')
      ? works()
      : doesNotWork('the added beta arrives exactly as set', 'it was missing or different')
  }
}

export const localHistoryChecks = [branchBack, closeAndReopen, changeRequest]
