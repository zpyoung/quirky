import { doesNotWork, works } from './check-outcomes.mjs'
import { ABSENT_HOOK } from './lifecycle-hooks.mjs'
import { toolResults, writeFiles } from './local-edit-checks.mjs'
import { readProbeLog } from './probe-run.mjs'

const REPLIES = ['probe-first-reply', 'probe-second-reply']
const FILE_TEXT = 'probe-file-text'

/** Holds a chat that reads a file, then goes on, and says what a user would find wrong, or null. */
async function chatProblem(context, options) {
  writeFiles(context.workspace.projectDir, { 'note.txt': FILE_TEXT })
  const replies = [
    { toolCalls: [{ id: 'read', name: 'read', input: { path: 'note.txt' } }] },
    { text: REPLIES[0] },
    { text: REPLIES[1] }
  ]
  const standin = await context.startStandin(({ index }) => replies[index] ?? { text: 'extra' })
  const piBolt = await context.startPiBolt({ standin, ...options })
  const runs = [await piBolt.prompt('read the note'), await piBolt.prompt('carry on')]

  if (standin.requests.length !== replies.length) {
    return `${standin.requests.length} requests reached the model instead of ${replies.length}`
  }
  if (!JSON.stringify(toolResults(standin.requests[1])).includes(FILE_TEXT)) {
    return 'the model did not receive the file it asked for'
  }
  if (!JSON.stringify(standin.requests[2].body.messages).includes(REPLIES[0])) {
    return 'the second message did not carry the first reply'
  }
  const shown = runs.every(({ events }, turn) =>
    events.some(
      ({ type, message }) =>
        type === 'message_end' &&
        message.role === 'assistant' &&
        JSON.stringify(message.content).includes(REPLIES[turn])
    )
  )
  return shown ? null : 'a reply did not come back over RPC'
}

const plainChat = {
  id: 'plain-chat',
  title: 'Plain chat',
  model: 'stand-in',
  async run(context) {
    const problem = await chatProblem(context, { extensionPath: null })
    return problem ? doesNotWork('a chat works with no extension loaded', problem) : works()
  }
}

const missingHook = {
  id: 'missing-hook',
  title: 'Missing hook',
  model: 'stand-in',
  async run(context) {
    const problem = await chatProblem(context, {
      config: { subscribeToAbsentHook: true, observeHooks: true }
    })
    if (problem) {
      return doesNotWork('a chat works when the extension asks for a hook pi-bolt lacks', problem)
    }
    const log = readProbeLog(context.workspace.logFile)
    if (!log.some(({ type, name }) => type === 'subscribed' && name === ABSENT_HOOK)) {
      return doesNotWork(
        'pi-bolt accepts an extension that asks for a hook it lacks',
        'the extension never got past asking for it'
      )
    }
    const ran = log.filter(({ type }) => type === 'hook')
    if (ran.some(({ name }) => name === ABSENT_HOOK)) {
      return doesNotWork('a hook pi-bolt lacks never runs', 'it ran')
    }
    return ran.length > 0
      ? works()
      : doesNotWork("the extension's other hooks still run", 'none ran')
  }
}

/**
 * `check`, which then also needs a chat to go on while `hooks` throw. It belongs to the check that
 * relies on them, so that a hook whose errors end a chat turns off only the modules that use it.
 */
export const withFailingHooks = (check, hooks) => ({
  ...check,
  async run(context) {
    const outcome = await check.run(context)
    if (outcome.status !== 'works') {
      return outcome
    }
    const { logFile } = context.workspace
    const logged = readProbeLog(logFile).length
    const problem = await chatProblem(context, { config: { failHooks: hooks } })
    if (problem) {
      return doesNotWork(`a chat goes on while ${hooks.join(' and ')} fail`, problem)
    }
    const threw = readProbeLog(logFile)
      .slice(logged)
      .flatMap(({ name, threw: failed }) => (failed ? [name] : []))
    const untested = hooks.find((name) => !threw.includes(name))
    return untested
      ? doesNotWork(`pi-bolt runs ${untested} in a chat, so that it can fail`, 'it never ran')
      : works()
  }
})

export const localChatChecks = [plainChat, missingHook]
