import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { STANDIN_MODEL_ID } from '../../pi-bolt-probe/probe-run.mjs'
import { startStandin } from '../../pi-bolt-probe/standin-model.mjs'
import { openPiBoltSession, piBoltArm } from './pi-bolt-arm.mjs'

const PROVIDER = 'standin'
const agentFolder = ({ folder }) => path.join(folder, 'agent')
/** Made-up prices, so that cost columns hold something to add up. */
const STANDIN_PRICES = { input: 1, output: 10, cacheRead: 0, cacheWrite: 0 }
const REPLY_USAGE = { input_tokens: 2000, output_tokens: 100 }
const STANDIN_KEY = 'standin'

/** What each behavior does: the edits of one turn after another. */
const BEHAVIORS = {
  solve: ({ solve }) => [solve],
  'solve-after-follow-up': ({ solve }) => [[], solve],
  partial: ({ partial }) => [partial],
  'break-existing': ({ breakExisting }) => [breakExisting],
  'needless-change': ({ needlessChange }) => [needlessChange],
  stall: () => ['stall'],
  'model-error': () => ['model-error']
}

/** The behavior in each repetition. It starts over after the last one. */
const SCRIPT = [
  {
    'bug-fix': 'solve',
    'shared-interface': 'solve',
    'long-context': 'solve',
    regression: 'solve',
    'clean-control': 'solve'
  },
  {
    'bug-fix': 'solve-after-follow-up',
    'shared-interface': 'partial',
    'long-context': 'stall',
    regression: 'break-existing',
    'clean-control': 'needless-change'
  },
  {
    'bug-fix': 'solve',
    'shared-interface': 'solve',
    'long-context': 'solve',
    regression: 'solve',
    'clean-control': 'model-error'
  }
]
const STALL_TIME_LIMIT_MS = 6000

const scriptedBehavior = ({ taskId, repetition }) =>
  SCRIPT[(repetition - 1) % SCRIPT.length][taskId]

export function editCall({ path: file, content, oldText, newText }) {
  return content === undefined
    ? { name: 'edit', input: { path: file, edits: [{ oldText, newText }] } }
    : { name: 'write', input: { path: file, content } }
}

/** The replies of one turn: read what it edits, edit it, then say so. */
function turnReplies(edits) {
  const files = [...new Set(edits.map((edit) => edit.path))]
  const steps = [
    files.map((file) => ({ name: 'read', input: { path: file } })),
    edits.map(editCall)
  ].filter((toolCalls) => toolCalls.length > 0)
  return [...steps.map((toolCalls) => ({ toolCalls })), { text: 'Finished.' }].map((reply) => ({
    ...reply,
    usage: REPLY_USAGE
  }))
}

function scriptReplies(turns) {
  const queue = turns.flatMap((turn) => (Array.isArray(turn) ? turnReplies(turn) : [turn]))
  return async () => {
    const reply = queue.shift() ?? { text: 'Nothing left to do.', usage: REPLY_USAGE }
    if (reply === 'stall') {
      return new Promise(() => {})
    }
    return reply === 'model-error' ? { status: 400, message: 'the stand-in refused' } : reply
  }
}

const modelSettings = (baseUrl) => ({
  providers: {
    [PROVIDER]: {
      baseUrl,
      apiKey: STANDIN_KEY,
      api: 'anthropic-messages',
      models: [
        {
          id: STANDIN_MODEL_ID,
          name: 'Stand-in',
          contextWindow: 200_000,
          maxTokens: 8192,
          cost: STANDIN_PRICES
        }
      ]
    }
  }
})

/**
 * Drives the real Pi-Bolt program with scripted replies. It exercises this pipeline and measures
 * nothing about an agent, because the replies come from each task's reference edits.
 *
 * @type {import('./harness-arm.mjs').HarnessAdapter}
 */
export const scriptedPiBoltArm = {
  ...piBoltArm,
  harness: 'pi-bolt-scripted',
  evidence: 'synthetic',
  selection: { model: `${PROVIDER}/${STANDIN_MODEL_ID}`, effort: 'off' },
  describe: (options) => ({
    ...piBoltArm.describe(options),
    settings: { ...piBoltArm.describe(options).settings, scriptedReplies: true }
  }),
  /** A stalled reply never ends, so its attempt gets a short limit instead of the task's own. */
  budgetFor: (budget, script) =>
    scriptedBehavior(script) === 'stall' ? { ...budget, timeoutMs: STALL_TIME_LIMIT_MS } : budget,
  plan: (context) => ({
    environment: { HOME: context.folder, PI_CODING_AGENT_DIR: agentFolder(context) },
    args: piBoltArm.plan(context).args
  }),
  async open(context) {
    const { script } = context
    const turns = BEHAVIORS[scriptedBehavior(script)](script.edits)
    const standin = await startStandin(scriptReplies(turns))
    try {
      await mkdir(agentFolder(context), { recursive: true })
      await writeFile(
        path.join(agentFolder(context), 'models.json'),
        JSON.stringify(modelSettings(standin.url))
      )
      const session = await openPiBoltSession(context)
      return {
        ...session,
        async stop() {
          // Pi-Bolt first, so it never sees its stand-in disappear and retries
          await session.stop()
          await standin.stop()
        }
      }
    } catch (error) {
      await standin.stop()
      throw error
    }
  }
}
