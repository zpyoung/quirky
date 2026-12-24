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
    const ran = readProbeLog(context.workspace.logFile).filter(({ type }) => type === 'hook')
    if (ran.some(({ name }) => name === ABSENT_HOOK)) {
      return doesNotWork('a hook pi-bolt lacks never runs', 'it ran')
    }
    return ran.length > 0
      ? works()
      : doesNotWork("the extension's other hooks still run", 'none ran')
  }
}

const failingHooks = {
  id: 'failing-hooks',
  title: 'Failing hooks',
  model: 'stand-in',
  async run(context) {
    const problem = await chatProblem(context, { config: { failHooks: true } })
    if (problem) {
      return doesNotWork('a chat works while every optional hook fails', problem)
    }
    // a single hook that never runs is left to the check of the module that needs it
    return readProbeLog(context.workspace.logFile).some(({ threw }) => threw)
      ? works()
      : doesNotWork('the hooks that fail are run at all', 'none ran')
  }
}

export const localChatChecks = [plainChat, missingHook, failingHooks]
