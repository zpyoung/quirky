import { NO_COST, usdCost } from './harness-arm.mjs'
import { readVersionText, startJsonLineProcess } from './json-line-process.mjs'

const TOKENS_PER_PRICE = 1_000_000

/** What reaches past the pinned tools: other agents, connected apps and installed plugins. */
const DISABLED_FEATURES = ['multi_agent', 'goals', 'apps', 'plugins', 'hooks']

const sharedArgs = ({ selection }) => [
  '--json',
  '--ignore-user-config',
  '--ignore-rules',
  '--skip-git-repo-check',
  '--model',
  selection.model,
  '--effort',
  selection.effort,
  '--web-search',
  'disabled',
  ...DISABLED_FEATURES.flatMap((feature) => ['--disable', feature]),
  // Its own sandbox cannot start inside the runner's, which already confines it
  '--dangerously-bypass-approvals-and-sandbox'
]

const turnArgs = (context, threadId) =>
  threadId === null
    ? ['exec', ...sharedArgs(context), '-']
    : ['exec', 'resume', ...sharedArgs(context), threadId, '-']

/** Codex counts cached tokens as input too. */
function usageOf({ input_tokens = 0, cached_input_tokens = 0, output_tokens = 0 } = {}) {
  return {
    input: input_tokens - cached_input_tokens,
    output: output_tokens,
    cacheRead: cached_input_tokens,
    cacheWrite: 0
  }
}

function costOf({ input, output, cacheRead }, prices) {
  const dollars = input * prices.input + cacheRead * prices.cachedInput + output * prices.output
  return usdCost(dollars / TOKENS_PER_PRICE, 'estimated')
}

function openSession(context) {
  const { command, workspace, environment, prices } = context
  const processes = []
  let usage = null
  let threadId = null
  let turns = 0
  let finishedTurns = 0

  const onRecord = (record) => {
    if (record.type === 'thread.started') {
      threadId = record.thread_id
    }
    if (record.type === 'turn.completed') {
      finishedTurns += 1
      // A resumed thread reports what it used since it began, so the latest figure is the total
      usage = usageOf(record.usage)
    }
  }

  return {
    async turn(prompt) {
      if (turns > 0 && threadId === null) {
        return { failure: 'harness-exited' }
      }
      turns += 1
      let isFailed = false
      const running = startJsonLineProcess(command, turnArgs(context, threadId), {
        cwd: workspace,
        environment,
        input: prompt,
        onRecord(record) {
          isFailed ||= record.type === 'turn.failed'
          onRecord(record)
        }
      })
      processes.push(running)
      const exitCode = await running.finished
      if (isFailed) {
        return { failure: 'model-error' }
      }
      return { failure: exitCode === 0 && finishedTurns === turns ? null : 'harness-exited' }
    },
    totals() {
      const cost = prices && usage ? costOf(usage, prices) : NO_COST
      const isWhole = finishedTurns === turns
      return {
        cost: isWhole || cost === NO_COST ? cost : { ...cost, quality: 'partial' },
        usage,
        // Codex does not say which model answered
        modelsServed: [],
        humanRequests: 0
      }
    },
    transcript: () => processes.map((running) => running.transcript()).join('\n'),
    async stop() {
      await Promise.all(processes.map((running) => running.stop()))
    }
  }
}

/**
 * Codex has no spending limit and always has a shell, so its arm records both differences.
 *
 * @type {import('./harness-arm.mjs').HarnessAdapter}
 */
export const codexArm = {
  harness: 'codex',
  evidence: 'live',
  program: 'codex',
  traceFolders: ['sessions'],
  adapterVersion: 1,
  async readVersion(binary, environment) {
    const text = (await readVersionText(binary, environment)) ?? ''
    const found = /\b(\d+\.\d+\.\d+[\w.-]*)/.exec(text)
    return found ? { harnessVersion: found[1], engineVersion: null } : null
  },
  describe: () => ({
    extensionSet: [],
    tools: ['shell', 'apply_patch', 'view_image'],
    settings: {
      ownSandbox: false,
      webSearch: false,
      delegation: false,
      userSettings: false,
      costLimit: false
    },
    costSource: 'price-table'
  }),
  plan: (context) => ({
    // Its databases keep every prompt, so each attempt gets its own
    environment: {
      HOME: context.folder,
      CODEX_HOME: context.signInFolder,
      CODEX_SQLITE_HOME: context.folder
    },
    args: turnArgs(context, null)
  }),
  open: async (context) => openSession(context)
}
