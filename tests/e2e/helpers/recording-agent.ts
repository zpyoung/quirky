import { mkdtempSync, writeFileSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { z } from 'zod'
import { buildFakeAgentCommandOverride } from './fake-agent-command-override'

const recordSchema = z.union([
  z.object({
    launch: z.string(),
    agent: z.enum(['opencode', 'claude']),
    args: z.array(z.string())
  }),
  z.object({ launch: z.string(), input: z.string() })
])

type Agent = 'opencode' | 'claude'
/** One process that a terminal of Quirky started, with everything it was given. */
export type RecordedLaunch = { agent: Agent; args: string[]; input: string }

/** Each opens a composer the way the real one does, so a launch may paste its prompt there. */
const PROGRAMS = {
  opencode: {
    version: '1.0.0',
    composer: '\x1b[?2004h\x1b[2J\x1b[HReady\r\n> \x1b[?25h',
    title: 'OpenCode working',
    busyEvent: 'SessionBusy'
  },
  claude: {
    version: '2.1.310 (Claude Code)',
    composer:
      '\x1b]0;Claude Code ready\x07\x1b[?2004h\x1b[?2031h\x1b[2J\x1b[HClaude Code\r\n❯\u00a0\x1b[?25h',
    title: null,
    busyEvent: null
  }
}

/** OpenCode reports busy through its title and the real hook, so live markers skip the launch grace period. */
const source = (agent: Agent, log: string) => `#!/usr/bin/env node
const { appendFileSync } = require('node:fs')
const { version, composer, title, busyEvent } = ${JSON.stringify(PROGRAMS[agent])}
if (process.argv.includes('--version')) {
  console.log(version)
  process.exit(0)
}
// Quirky also asks an installed agent about itself, which starts no work.
if (!process.env.QUIRKY_PANE_KEY) {
  process.exit(0)
}
const launch = Date.now() + '-' + process.pid
const record = (what) => appendFileSync(${JSON.stringify(log)}, JSON.stringify({ launch, ...what }) + '\\n')
record({ agent: ${JSON.stringify(agent)}, args: process.argv.slice(2) })
process.title = ${JSON.stringify(agent)}
process.stdin.setRawMode?.(true)
process.stdin.setEncoding('utf8')
process.stdin.resume()
async function reportBusy() {
  const response = await fetch('http://127.0.0.1:' + process.env.QUIRKY_AGENT_HOOK_PORT + '/hook/${agent}', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Quirky-Agent-Hook-Token': process.env.QUIRKY_AGENT_HOOK_TOKEN
    },
    body: JSON.stringify({
      paneKey: process.env.QUIRKY_PANE_KEY,
      tabId: process.env.QUIRKY_TAB_ID,
      worktreeId: process.env.QUIRKY_WORKTREE_ID,
      launchToken: process.env.QUIRKY_AGENT_LAUNCH_TOKEN,
      env: process.env.QUIRKY_AGENT_HOOK_ENV,
      version: process.env.QUIRKY_AGENT_HOOK_VERSION,
      payload: { hook_event_name: busyEvent, sessionID: 'recording-' + process.pid }
    })
  })
  if (!response.ok) {
    throw new Error('Recording agent hook refused: ' + response.status)
  }
}
const working = () => {
  if (busyEvent) {
    process.stdout.write('\\x1b]0;' + title + '\\x07')
    reportBusy().catch((error) => console.error(error))
  }
}
process.stdin.on('data', (input) => {
  record({ input })
  working()
})
process.stdout.write(composer)
if (process.argv.includes('--prompt')) {
  working()
}
`

/** Stands in for these installed agents and records what each process was started with. */
export function createRecordingAgents(agents: Agent[]) {
  const directory = mkdtempSync(join(tmpdir(), 'quirky-recording-agent-'))
  const log = join(directory, 'launches.jsonl')
  const programOf = (agent: Agent) => join(directory, agent)
  agents.forEach((agent) => writeFileSync(programOf(agent), source(agent, log), { mode: 0o755 }))
  return {
    /** For `agentCmdOverrides`, because a login shell can put other directories first. */
    commandOf: (agent: Agent) => buildFakeAgentCommandOverride(programOf(agent)),
    searchPath: [directory, process.env.PATH ?? ''].join(delimiter),
    /** Each process that was started, oldest first. */
    async launches(): Promise<RecordedLaunch[]> {
      const launches = new Map<string, RecordedLaunch>()
      const text = await readFile(log, 'utf8').catch(() => '')
      for (const line of text.split('\n').filter(Boolean)) {
        const found = recordSchema.parse(JSON.parse(line))
        const before = launches.get(found.launch)
        if ('args' in found) {
          launches.set(found.launch, { agent: found.agent, args: found.args, input: '' })
        } else if (before) {
          before.input += found.input
        }
      }
      return [...launches.values()]
    },
    remove: () => rm(directory, { recursive: true, force: true })
  }
}

/** Every prompt that a process got, whether on its command line or pasted into its composer. */
export function promptsOf({ args, input }: RecordedLaunch): string[] {
  const option = args.findIndex((arg) => arg === '--prompt' || arg === '--')
  const typed = option === -1 ? [] : args.slice(option + 1, option + 2)
  const pasted = input
    .split('\x1b[200~')
    .slice(1)
    .map((rest) => rest.split('\x1b[201~')[0] ?? '')
  return [...typed, ...pasted].map((prompt) => prompt.replaceAll(/\r\n?/g, '\n'))
}
