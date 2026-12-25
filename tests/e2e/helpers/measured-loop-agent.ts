import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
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
  /** What the agent of a pipeline stage costs. It then stays at work until something ends it. */
  stageCostUsd?: number
}

const commandResultSchema = z.object({
  args: z.array(z.string()),
  code: z.number(),
  output: z.string()
})
type CommandResult = z.infer<typeof commandResultSchema>

export type MeasuredLoopAgent = FakeLoopAgent & {
  /** The kinds of `claude -p` prompt answered so far, oldest first. */
  answered: () => string[]
  /** Has iteration 1 run these with the compiled CLI, from the agent's own terminal. */
  setCommands: (userDataDir: string, commands: readonly string[][], cli?: string) => void
  commandResults: () => CommandResult[]
  /** What each agent of a pipeline stage was told, oldest first. */
  stagePrompts: () => string[]
}

const linesOf = (file: string): unknown[] =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : []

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
  { costsUsd = [], answers, codex = false, stageCostUsd = 0 }: MeasuredLoopAgentOptions = {}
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

// one agent runs these, as it would with its shell tool, so the host sees whose terminal asks
function runCommands() {
  const file = path.join(__dirname, 'commands.json')
  if (!fs.existsSync(file)) return
  const { userDataDir, cli, commands } = JSON.parse(fs.readFileSync(file, 'utf8'))
  for (const args of commands) {
    const { status, stdout, stderr } = require('node:child_process').spawnSync(
      process.execPath,
      [cli, ...args],
      {
        encoding: 'utf8',
        env: { ...process.env, QUIRKY_USER_DATA_PATH: userDataDir, QUIRKY_DEV_CLI_INVOCATION: '1' }
      }
    )
    fs.appendFileSync(
      path.join(__dirname, 'command-results.jsonl'),
      JSON.stringify({ args, code: status ?? -1, output: stdout + stderr }) + '\\n'
    )
  }
}

async function workOnStage() {
  finished = 1
  fs.appendFileSync(path.join(__dirname, 'stages.jsonl'), JSON.stringify(received) + '\\n')
  await report('UserPromptSubmit', 'pipeline stage')
  recordCost(${stageCostUsd})
}

async function work() {
  if (received.includes('stage_advance')) {
    if (finished === 0) await workOnStage()
    return
  }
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
  if (n === 1 && !approach) runCommands()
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
// a launch can bring its prompt as an argument
if (process.argv.join('\\n').includes('stage_advance')) {
  received = process.argv.slice(2).join('\\n')
  pending = setTimeout(work, 1_500)
}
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
    setCommands: (userDataDir, commands, cli = path.resolve('out', 'cli', 'index.js')) =>
      writeFileSync(
        path.join(agent.directory, 'commands.json'),
        JSON.stringify({ userDataDir, cli, commands })
      ),
    commandResults: () =>
      linesOf(path.join(agent.directory, 'command-results.jsonl')).map((line) =>
        commandResultSchema.parse(line)
      ),
    stagePrompts: () =>
      linesOf(path.join(agent.directory, 'stages.jsonl')).map((line) => z.string().parse(line)),
    remove: () => {
      try {
        assertOnlyScriptedPrompts(agent.directory)
      } finally {
        agent.remove()
      }
    }
  }
}
