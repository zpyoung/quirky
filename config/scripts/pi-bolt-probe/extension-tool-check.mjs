import { doesNotWork, works } from './check-outcomes.mjs'
import { toolResults } from './local-edit-checks.mjs'
import { readProbeLog } from './probe-run.mjs'

const TOOL_COMMAND = 'probe-tool'

const TOOL = 'probe_added_tool'
const ANSWER = 'the added tool answered'
const FAILURE = 'the added tool refused'

/** Adds the check's tool only when told to, so it reaches Pi after the start. */
export function registerExtensionToolCommand(pi, probe) {
  const tool = {
    name: TOOL,
    label: 'Probe',
    description: 'A tool the probe adds to a running chat.',
    parameters: {
      type: 'object',
      properties: { size: { type: 'string', enum: ['small', 'large'] } },
      required: ['size'],
      additionalProperties: false
    },
    async execute(toolCallId, { size }) {
      probe.log({ type: 'tool-ran', toolCallId, size })
      const isError = size === 'large'
      const text = isError ? FAILURE : ANSWER
      return { content: [{ type: 'text', text }], details: { kept: size }, isError }
    }
  }
  const others = () => pi.getActiveTools().filter((name) => name !== TOOL)
  const steps = {
    add() {
      const names = pi.getAllTools().map(({ name }) => name)
      probe.log({
        type: 'tools-known',
        builtIn: names.includes('bash'),
        taken: names.includes(TOOL)
      })
      pi.registerTool(tool)
    },
    withdraw: () => pi.setActiveTools(others()),
    restore: () => pi.setActiveTools([...others(), TOOL])
  }
  pi.registerCommand(TOOL_COMMAND, {
    description: 'Add, withdraw or restore the probe’s tool',
    handler: async (step) => steps[step.trim()]?.()
  })
}

const offered = (request) => request.body.tools.some(({ name }) => name === TOOL)

export const extensionToolCheck = {
  id: 'extension-tool',
  title: 'Tool added by an extension',
  model: 'stand-in',
  async run(context) {
    const calls = [
      { id: 'good', name: TOOL, input: { size: 'small' } },
      { id: 'failed', name: TOOL, input: { size: 'large' } },
      { id: 'malformed', name: TOOL, input: { size: 'none', extra: true } }
    ]
    const standin = await context.startStandin(({ index }) =>
      index === 1 ? { toolCalls: calls } : { text: 'done' }
    )
    const piBolt = await context.startPiBolt({ standin })
    const chat = async (step) => {
      if (step) {
        await piBolt.prompt(`/${TOOL_COMMAND} ${step}`)
      }
      const before = standin.requests.length
      const { events } = await piBolt.prompt('go on')
      return { events, request: standin.requests[before], after: standin.requests[before + 1] }
    }

    if (offered((await chat()).request)) {
      return doesNotWork('a tool is offered once an extension adds it', 'it was already there')
    }
    const added = await chat('add')
    const known = readProbeLog(context.workspace.logFile).find(({ type }) => type === 'tools-known')
    if (!known?.builtIn || known.taken) {
      return doesNotWork('an extension can see which tool names are taken', 'the list was wrong')
    }
    if (!offered(added.request)) {
      return doesNotWork('a tool added to a running chat reaches the model', 'it was not offered')
    }
    const ran = readProbeLog(context.workspace.logFile).filter(({ type }) => type === 'tool-ran')
    if (ran.map(({ toolCallId }) => toolCallId).join() !== 'good,failed') {
      return doesNotWork(
        'the tool runs once per valid call, with the id the model gave it',
        `it ran for ${ran.length} of 3 calls, 2 of them valid`
      )
    }
    const [good, failed, malformed] = toolResults(added.after)
    const said = (result, text) => JSON.stringify(result.content).includes(text)
    if (!said(good, ANSWER) || good.is_error || !said(failed, FAILURE) || !failed.is_error) {
      return doesNotWork('the model gets the tool’s answer and its failure', 'one was wrong')
    }
    if (!malformed.is_error || !said(malformed, 'size') || !said(malformed, 'extra')) {
      return doesNotWork(
        'a call that breaks the tool’s schema is refused, naming the fields',
        'a field was not named'
      )
    }
    const kept = added.events.find(
      ({ type, toolCallId }) => type === 'tool_execution_end' && toolCallId === 'good'
    )
    if (kept?.result?.details?.kept !== 'small') {
      return doesNotWork('the tool’s details are kept with its result', 'they were missing')
    }
    if (offered((await chat('withdraw')).request)) {
      return doesNotWork('a withdrawn tool is no longer offered', 'it still was')
    }
    return offered((await chat('restore')).request)
      ? works()
      : doesNotWork('a withdrawn tool can come back', 'it was not offered')
  }
}
