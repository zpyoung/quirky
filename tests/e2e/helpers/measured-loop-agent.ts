import { FAKE_CODEX_LAUNCH_PROBES_SOURCE } from './fake-codex-launch-probes'
import { createFakeLoopAgent, type FakeLoopAgent } from './idle-loop-agent'
import {
  answeredPrompts,
  assertOnlyScriptedPrompts,
  scriptedModelAnswersSource,
  type ScriptedModelAnswers
} from './scripted-model-answers'

/** Text, or the bytes of a file that isn't text. */
type FileContent = string | { readonly base64: string }
type FileContents = Readonly<Record<string, FileContent>>

type MeasuredLoopAgentOptions = {
  /** What iteration `n` cost, written to Claude's transcript where the usage scan finds it. */
  costsUsd?: readonly number[]
  /** Answers to the host's `claude -p` calls. A call without one fails the test on `remove`. */
  answers?: ScriptedModelAnswers
  /** Also installs `codex`, which does the same work, or its own, and reports through its hooks. */
  codex?: boolean | readonly FileContents[]
}

export type MeasuredLoopAgent = FakeLoopAgent & {
  /** The kinds of `claude -p` prompt answered so far, oldest first. */
  answered: () => string[]
}

/** Priced per input token, so a cost needs no other kind of token. */
const PRICED_MODEL = { id: 'claude-opus-5-5', usdPerMillionInputTokens: 4 }

const COMPOSERS = {
  claude: '\\x1b[?2004h\\x1b[?2031h❯\\u00a0',
  codex: '\\x1b[?2004h› \\x1b[2mAsk Codex to do anything\\x1b[22m\\r\\x1b[2C'
}

/**
 * A stand-in for `claude` that writes `results[n - 1]` into its workspace in iteration `n`, then
 * reports a finished turn through the agent hooks. Each result maps a file name to its content. As
 * a race worker, which is told no iteration, it writes the approach that its hint names; a list
 * gives each worker with that hint the next entry.
 */
export function createMeasuredLoopAgent(
  results: readonly FileContents[],
  approaches: Readonly<Record<string, FileContents | readonly FileContents[]>> = {},
  { costsUsd = [], answers, codex = false }: MeasuredLoopAgentOptions = {}
): MeasuredLoopAgent {
  const work = (cli: keyof typeof COMPOSERS): string => `
const fs = require('node:fs')
const path = require('node:path')
const results = ${JSON.stringify(cli === 'codex' && Array.isArray(codex) ? codex : results)}
const approaches = ${JSON.stringify(approaches)}
const costsUsd = ${JSON.stringify(cli === 'claude' ? costsUsd : [])}
const sessionId = require('node:crypto').randomUUID()
let received = ''
let finished = 0
let pending = null

// the agent outlives a restart of the app, which then listens elsewhere and says where in this file
function hookEnvironment() {
  const { env } = process
  const file = env.QUIRKY_AGENT_HOOK_ENDPOINT
  const published = file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const entries = [...published.matchAll(/^(\\w+)=(.+)$/gm)].map(([, name, value]) => [name, value])
  return { ...env, ...Object.fromEntries(entries) }
}

async function report(hook_event_name, prompt) {
  const env = hookEnvironment()
  const response = await fetch('http://127.0.0.1:' + env.QUIRKY_AGENT_HOOK_PORT + '/hook/${cli}', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Quirky-Agent-Hook-Token': env.QUIRKY_AGENT_HOOK_TOKEN
    },
    body: JSON.stringify({
      paneKey: env.QUIRKY_PANE_KEY,
      tabId: env.QUIRKY_TAB_ID,
      worktreeId: env.QUIRKY_WORKTREE_ID,
      env: env.QUIRKY_AGENT_HOOK_ENV,
      version: env.QUIRKY_AGENT_HOOK_VERSION,
      payload: { hook_event_name, prompt, session_id: sessionId }
    })
  })
  if (response.status !== 204) throw new Error('Hook rejected: ' + response.status)
}

function recordCost(costUsd) {
  const id = require('node:crypto').randomUUID()
  const directory = path.join(require('node:os').homedir(), '.claude', 'projects', 'e2e-loop')
  fs.mkdirSync(directory, { recursive: true })
  fs.appendFileSync(
    path.join(directory, sessionId + '.jsonl'),
    JSON.stringify({
      type: 'assistant',
      uuid: id,
      sessionId,
      timestamp: new Date().toISOString(),
      cwd: process.cwd(),
      requestId: 'req-' + id,
      message: {
        id: 'msg-' + id,
        model: '${PRICED_MODEL.id}',
        usage: {
          input_tokens: Math.round((costUsd / ${PRICED_MODEL.usdPerMillionInputTokens}) * 1e6),
          output_tokens: 0
        }
      }
    }) + '\\n'
  )
}

function approachFiles(approach) {
  const files = approaches[approach]
  if (!Array.isArray(files)) return files
  const taken = path.join(__dirname, 'approach-' + approach)
  fs.appendFileSync(taken, 'x')
  return files[fs.statSync(taken).size - 1]
}

async function work() {
  const approach = received.match(/Approach to take: (\\w+)/)?.[1]
  const n = Number(
    [...received.matchAll(/This is iteration (\\d+)/g)].at(-1)?.[1] ?? (approach ? 1 : 0)
  )
  if (n <= finished) return
  finished = n
  await report('UserPromptSubmit', approach ?? 'iteration ' + n)
  const files = approach ? approachFiles(approach) : results[n - 1]
  for (const [file, content] of Object.entries(files ?? {})) {
    fs.writeFileSync(
      file,
      typeof content === 'string' ? content : Buffer.from(content.base64, 'base64')
    )
  }
  if (!approach && costsUsd[n - 1] !== undefined) recordCost(costsUsd[n - 1])
  await report('Stop')
}

process.stdin.setRawMode?.(true)
process.stdin.on('data', (chunk) => {
  received += chunk
  // the paste and its submit key arrive apart, and a turn may only start after both
  clearTimeout(pending)
  pending = setTimeout(work, 1_500)
})
// the CLI's composer, without which the host waits two minutes for one before it sends a prompt
process.stdout.write('${COMPOSERS[cli]}')
setInterval(() => {}, 60_000)
`
  const agent = createFakeLoopAgent(
    `${answers ? scriptedModelAnswersSource(answers) : ''}${work('claude')}`,
    codex ? `${FAKE_CODEX_LAUNCH_PROBES_SOURCE}${work('codex')}` : undefined
  )
  return {
    ...agent,
    answered: () => answeredPrompts(agent.directory),
    remove: () => {
      try {
        assertOnlyScriptedPrompts(agent.directory)
      } finally {
        agent.remove()
      }
    }
  }
}
