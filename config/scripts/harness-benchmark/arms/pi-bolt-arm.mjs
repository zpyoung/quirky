import path from 'node:path'
import { startPiBoltRpc } from '../../pi-bolt-probe/pi-bolt-rpc.mjs'
import { parseVersions } from '../../pi-bolt-probe/probe-run.mjs'
import { NO_COST, toolNames, usdCost } from './harness-arm.mjs'
import { readVersionText } from './json-line-process.mjs'

const TOOL_NAMES = { read: ['read'], search: ['grep', 'find', 'ls'], edit: ['edit', 'write'] }
/** What Pi-Bolt loads on its own. Naming each one keeps out whatever the person installed. */
const STOCK_EXTENSIONS = ['mcp', 'llama.cpp', 'codemode', 'tool-search']
const ANSWERED_UI_REQUESTS = new Set(['select', 'confirm', 'input', 'editor'])
const STOCK_FLAGS = ['--no-approve', '--offline']

const [firstExtension, ...otherExtensions] = STOCK_EXTENSIONS.map((name) => `builtin:${name}`)

const sessionArgs = ({ selection, tools }) => [
  ...otherExtensions.flatMap((extension) => ['--extension', extension]),
  ...STOCK_FLAGS,
  '--tools',
  toolNames(TOOL_NAMES, tools).join(','),
  '--model',
  selection.model,
  '--thinking',
  selection.effort
]

const usageOf = ({ input = 0, output = 0, cacheRead = 0, cacheWrite = 0 } = {}) => ({
  input,
  output,
  cacheRead,
  cacheWrite
})

const assistantMessages = (events) =>
  events.flatMap(({ type, message }) =>
    type === 'message_end' && message?.role === 'assistant' ? [message] : []
  )

/** Starts Pi-Bolt in RPC mode and lets each prompt settle. */
export async function openPiBoltSession(context) {
  const { command, workspace, folder, environment, maxCostUsd } = context
  const client = startPiBoltRpc({
    command,
    cwd: workspace,
    env: environment,
    extensionPath: firstExtension,
    sessionDir: path.join(folder, 'sessions'),
    args: sessionArgs(context)
  })
  let settledStats = null
  let stopping

  const spentUsd = () =>
    assistantMessages(client.events).reduce((sum, { usage }) => sum + (usage?.cost?.total ?? 0), 0)
  const humanRequests = () =>
    client.events.filter(
      ({ type, method }) => type === 'extension_ui_request' && ANSWERED_UI_REQUESTS.has(method)
    )
  const stop = () => (stopping ??= client.stop())

  try {
    await client.request({ type: 'get_state' })
  } catch (error) {
    await stop()
    throw error
  }

  return {
    async turn(prompt) {
      const since = client.events.length
      let isOverBudget = false
      // Pi-Bolt has no spending limit of its own, so stop it once a finished reply passes ours
      const overBudget = client
        .waitForEvent(() => spentUsd() > maxCostUsd, { since })
        .then(() => {
          isOverBudget = true
          return client.request({ type: 'abort' })
        })
      overBudget.catch(() => {})
      settledStats = null
      try {
        await client.prompt(prompt)
        settledStats = await client.request({ type: 'get_session_stats' })
      } catch {
        return { failure: 'harness-exited' }
      }
      if (isOverBudget) {
        return { failure: 'attempt-budget' }
      }
      const last = assistantMessages(client.events.slice(since)).at(-1)
      return { failure: !last || last.stopReason === 'error' ? 'model-error' : null }
    },
    totals() {
      const messages = assistantMessages(client.events)
      const partial = messages.length > 0 ? usdCost(spentUsd(), 'partial') : NO_COST
      return {
        cost: settledStats ? usdCost(settledStats.cost, 'reported') : partial,
        usage: settledStats ? usageOf(settledStats.tokens) : null,
        modelsServed: [
          ...new Set(messages.map((message) => message.responseModel ?? message.model))
        ],
        humanRequests: humanRequests().length
      }
    },
    transcript: () => client.events.map((event) => JSON.stringify(event)).join('\n'),
    stop
  }
}

/** @type {import('./harness-arm.mjs').HarnessAdapter} */
export const piBoltArm = {
  harness: 'pi-bolt',
  evidence: 'live',
  program: 'pi-bolt',
  adapterVersion: 1,
  async readVersion(binary, environment) {
    const found = parseVersions((await readVersionText(binary, environment)) ?? '')
    return found ? { harnessVersion: found.piBoltVersion, engineVersion: found.piVersion } : null
  },
  describe: ({ tools }) => ({
    extensionSet: STOCK_EXTENSIONS.map((name) => `builtin:${name}`),
    tools: toolNames(TOOL_NAMES, tools),
    settings: { contextFiles: false, skills: false, promptTemplates: false, projectFiles: false },
    costSource: 'harness-reported'
  }),
  plan: (context) => ({
    environment: { HOME: context.folder, PI_CODING_AGENT_DIR: context.signInFolder },
    args: sessionArgs(context)
  }),
  open: openPiBoltSession
}
