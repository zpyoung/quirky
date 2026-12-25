import { randomUUID } from 'node:crypto'
import { NO_COST, toolNames, usdCost } from './harness-arm.mjs'
import { readVersionText, startJsonLineProcess } from './json-line-process.mjs'

const TOOL_NAMES = { read: ['Read'], search: ['Glob', 'Grep'], edit: ['Edit', 'Write'] }

const turnArgs = ({ selection, tools }, { sessionId, isFirst, maxCostUsd }) => [
  '--print',
  '--output-format',
  'stream-json',
  '--verbose',
  '--restricted',
  '--strict-mcp-config',
  '--permission-mode',
  'acceptEdits',
  '--permission-prompts',
  'none',
  '--tools',
  toolNames(TOOL_NAMES, tools).join(','),
  '--model',
  selection.model,
  '--effort',
  selection.effort,
  '--max-budget-usd',
  maxCostUsd.toFixed(4),
  isFirst ? '--session-id' : '--resume',
  sessionId
]

const usageOf = (usage) => ({
  input: usage?.input_tokens ?? 0,
  output: usage?.output_tokens ?? 0,
  cacheRead: usage?.cache_read_input_tokens ?? 0,
  cacheWrite: usage?.cache_creation_input_tokens ?? 0
})

const sumUsage = (usages) =>
  usages.reduce(
    (total, usage) => ({
      input: total.input + usage.input,
      output: total.output + usage.output,
      cacheRead: total.cacheRead + usage.cacheRead,
      cacheWrite: total.cacheWrite + usage.cacheWrite
    }),
    usageOf()
  )

function failureOf(result, exitCode) {
  if (!result) {
    return 'harness-exited'
  }
  if (result.subtype === 'error_max_budget_usd') {
    return 'attempt-budget'
  }
  return result.is_error || exitCode !== 0 ? 'model-error' : null
}

function openSession(context) {
  const { command, workspace, environment } = context
  const sessionId = randomUUID()
  const results = []
  const processes = []
  const seenModels = new Set()
  let turns = 0

  // A resumed session reports what it cost since it began, but limits only the new turn
  const spentUsd = () => results.at(-1)?.total_cost_usd ?? 0

  return {
    async turn(prompt) {
      turns += 1
      let result = null
      const running = startJsonLineProcess(
        command,
        turnArgs(context, {
          sessionId,
          isFirst: turns === 1,
          maxCostUsd: Math.max(context.maxCostUsd - spentUsd(), 0.0001)
        }),
        {
          cwd: workspace,
          environment,
          input: prompt,
          onRecord(record) {
            if (record.type === 'assistant' && record.message?.model) {
              seenModels.add(record.message.model)
            }
            if (record.type === 'result') {
              result = record
              results.push(record)
            }
          }
        }
      )
      processes.push(running)
      const exitCode = await running.finished
      return { failure: failureOf(result, exitCode) }
    },
    totals() {
      const isWhole = results.length === turns && turns > 0
      return {
        cost: results.length > 0 ? usdCost(spentUsd(), isWhole ? 'reported' : 'partial') : NO_COST,
        usage: results.length > 0 ? sumUsage(results.map(({ usage }) => usageOf(usage))) : null,
        modelsServed: [
          ...new Set([
            ...seenModels,
            ...results.flatMap(({ modelUsage }) => Object.keys(modelUsage ?? {}))
          ])
        ],
        humanRequests: results.reduce(
          (sum, { permission_denials: denials }) => sum + (denials?.length ?? 0),
          0
        )
      }
    },
    transcript: () => processes.map((running) => running.transcript()).join('\n'),
    async stop() {
      await Promise.all(processes.map((running) => running.stop()))
    }
  }
}

/** @type {import('./harness-arm.mjs').HarnessAdapter} */
export const claudeCodeArm = {
  harness: 'claude-code',
  evidence: 'live',
  program: 'claude',
  traceFolders: ['projects'],
  // It keeps its sign-in in the keychain. The arm has no shell that could ask for another secret.
  homeFolders: ['Library/Keychains'],
  adapterVersion: 1,
  async readVersion(binary, environment) {
    const found = /^(\d+\.\d+\.\d+[\w.+-]*)/.exec(
      (await readVersionText(binary, environment)) ?? ''
    )
    return found ? { harnessVersion: found[1], engineVersion: null } : null
  },
  describe: ({ tools }) => ({
    extensionSet: [],
    tools: toolNames(TOOL_NAMES, tools),
    settings: { permissionMode: 'acceptEdits', restricted: true, userSettings: false },
    costSource: 'harness-reported'
  }),
  plan: (context) => ({
    environment: { CLAUDE_CONFIG_DIR: context.signInFolder },
    args: turnArgs(context, {
      sessionId: 'planned',
      isFirst: true,
      maxCostUsd: context.maxCostUsd
    })
  }),
  open: async (context) => openSession(context)
}
