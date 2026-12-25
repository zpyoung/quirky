import { existsSync } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { doesNotWork, works } from './check-outcomes.mjs'
import { toolResults } from './local-edit-checks.mjs'
import { readProbeLog } from './probe-run.mjs'
import { ADDED, FINDER } from './tool-selection-hooks.mjs'

const HELD_BACK = ['bash', 'write']

const toolNames = ({ body }) => (body.tools ?? []).map(({ name }) => name)
const promptText = ({ body }) => JSON.stringify(body.system ?? '')

const toolSelection = {
  id: 'tool-selection',
  title: 'Tool selection',
  model: 'stand-in',
  async run(context) {
    const { projectDir, logFile } = context.workspace
    const script = [
      { text: 'done' },
      {
        toolCalls: [
          { name: 'write', input: { path: 'held-back.txt', content: 'written' } },
          { name: FINDER, input: {} }
        ]
      },
      { toolCalls: [{ name: ADDED, input: {} }] }
    ]
    const standin = await context.startStandin(({ index }) => script[index] ?? { text: 'done' })
    const plain = await context.startPiBolt({ standin, extensionPath: null })
    await plain.prompt('hello')
    await plain.stop()

    const piBolt = await context.startPiBolt({
      standin,
      config: { selectTools: { holdBack: HELD_BACK } }
    })
    await piBolt.prompt('use a tool you are not shown')
    const { sessionFile } = await piBolt.request({ type: 'get_state' })
    await piBolt.stop()
    const reopened = await context.startPiBolt({
      standin,
      extensionPath: null,
      args: ['--session', sessionFile]
    })
    await reopened.prompt('and without the extension')

    const [before, narrowed, found, ran, after] = standin.requests
    if (!after) {
      return doesNotWork('every scripted request arrives', 'at least one was missing')
    }
    const all = toolNames(before)
    const kept = all.filter((name) => !HELD_BACK.includes(name))
    if (all.length !== kept.length + HELD_BACK.length) {
      return doesNotWork('this build starts with the tools to hold back', 'one was not there')
    }
    if (!isDeepStrictEqual(toolNames(narrowed), [...kept, FINDER])) {
      return doesNotWork(
        'a tool that is held back is left out of the request, and only that',
        'the request listed different tools'
      )
    }
    if (promptText(narrowed).includes('- write:')) {
      return doesNotWork('the prompt leaves out a tool that is held back', 'it still named one')
    }
    if (toolResults(found)[0]?.is_error || !existsSync(path.join(projectDir, 'held-back.txt'))) {
      return doesNotWork('a tool that is held back still runs when called', 'it did not run')
    }
    if (!isDeepStrictEqual(toolNames(found), [...all, FINDER, ADDED])) {
      return doesNotWork(
        'the next request has the held-back tools in their old order, and the added one',
        'the request listed different tools'
      )
    }
    if (!JSON.stringify(toolResults(ran).at(-1)).includes('the added tool ran')) {
      return doesNotWork('a tool added during a turn runs in that turn', 'it did not run')
    }
    if (!isDeepStrictEqual(toolNames(after), all)) {
      return doesNotWork(
        'without the extension the chat has the tools it started with',
        'the request listed different tools'
      )
    }
    const { owners = {} } = readProbeLog(logFile).find(({ type }) => type === 'tool-owners') ?? {}
    return all.every((name) => owners[name] === `builtin:${name}`)
      ? works()
      : doesNotWork('Pi says which tools are its own', 'at least one was not marked')
  }
}

export const localToolSelectionChecks = [toolSelection]
