/**
 * A scriptable stand-in for an agent CLI, for orchestration push-delivery E2E.
 *
 * Why a purpose-built process and not a bare shell emitting titles: push-on-idle
 * is gated on the status Quirky infers from live OSC titles and delivers by
 * writing into the pane's foreground process. A shell echoes rather than
 * records, so it can prove the gate but never the payload. This process owns
 * both sides — the test drives its title through a control file and it appends
 * every stdin chunk to a ledger, which is what makes "the pointer and the Enter
 * reached the agent" an assertion instead of an inference.
 *
 * Titles come from a polled file, not stdin, because orchestration writes to
 * stdin itself; a stdin control channel could not tell a test command apart from
 * the delivery under test.
 *
 * Why it runs in the pane the fixture already opened, rather than a pane created
 * for it: terminal.create waits up to 10s for a renderer graph sync to bind the
 * new tab's handle, and a headless CI renderer misses that deadline — every spec
 * here died on 'Timed out waiting for terminal handle after creation'. Nothing
 * on the delivery path reads a pane's agent metadata (it resolves the leaf, the
 * OSC title, and PTY liveness), so a foreground process in a mounted pane
 * exercises the same code with none of that startup race.
 */
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** `detectAgentStatusFromTitle` reads these as agent-name + strong keyword. */
export const CODEX_IDLE_TITLE = 'Codex done'
export const CODEX_WORKING_TITLE = 'Codex working'
/** Also satisfies `isCursorAgentTitle`, which suppresses the synthesized Enter. */
export const CURSOR_IDLE_TITLE = 'Cursor Ready'

export type AgentLedgerEntry = {
  pid: number
  at: number
  event: 'start' | 'stdin' | 'title' | 'ping-reply'
  data?: string
  title?: string
  code?: number | string
  response?: unknown
  terminalHandle?: string
  tty?: boolean
}

const AGENT_SOURCE = `
const { appendFileSync, existsSync, readFileSync, statSync } = require('node:fs')
const { execFile } = require('node:child_process')

const [ledgerPath, controlPath, encodedOptions] = process.argv.slice(2)
const { titleOnStdin: reaction, replyToUserPing, explicitReply } = JSON.parse(
  Buffer.from(encodedOptions, 'base64').toString('utf8')
)
let reactionSeen = ''
let reacted = false
let pingSeen = ''
let replied = false

function log(entry) {
  try {
    appendFileSync(ledgerPath, JSON.stringify({ pid: process.pid, at: Date.now(), ...entry }) + '\\n')
  } catch {}
}

log({ event: 'start', terminalHandle: process.env.QUIRKY_TERMINAL_HANDLE, tty: !!process.stdin.isTTY })

function replyOnce(config, to, pingId) {
  replied = true
  execFile(process.execPath, [
    config.cliPath, 'chat', 'ping', to, '--reply-to', pingId, '--text', config.text, '--json'
  ], {
    env: { ...process.env, QUIRKY_USER_DATA_PATH: config.profile, QUIRKY_DEV_CLI_INVOCATION: '1' },
    timeout: 15_000
  }, (error, stdout) => {
    let response
    try { response = JSON.parse(stdout) } catch {}
    log({ event: 'ping-reply', code: error?.code ?? 0, response })
  })
}

// Raw mode is what every agent TUI does, and it is load-bearing here: a cooked
// PTY applies ICRNL, so the synthesized Enter would arrive as \\n and be
// indistinguishable from the pointer's own newlines.
if (process.stdin.isTTY) {
  process.stdin.setRawMode(true)
}

// Every byte orchestration pushes lands here — pointer text and Enter alike.
process.stdin.on('data', (chunk) => {
  const data = chunk.toString()
  log({ event: 'stdin', data })
  if (replyToUserPing && !replied) {
    pingSeen = (pingSeen + data).slice(-8192)
    const match = /Reply with: \\S+ chat ping (@[a-z0-9-]+) --reply-to (ping_[a-z0-9_]+) --text "[^"]+"\\x1b\\[201~\\r/.exec(pingSeen)
    if (match) replyOnce(replyToUserPing, match[1], match[2])
  }
  if (!reaction || reacted) return
  reactionSeen = (reactionSeen + data).slice(-8192)
  if (!reactionSeen.includes(reaction.needle)) return
  reacted = true
  process.stdout.write('\\u001b]0;' + reaction.title + '\\u0007')
  log({ event: 'title', title: reaction.title })
})
process.stdin.resume()

// A separate, one-shot fixture control cannot be triggered by received PTY input.
if (explicitReply) setInterval(() => {
  if (replied) return
  let request
  try { request = JSON.parse(readFileSync(controlPath + '.reply', 'utf8')) } catch { return }
  if (!/^@[a-z][a-z0-9-]+$/.test(request.to) || !/^ping_[a-zA-Z0-9_-]{8,64}$/.test(request.pingId)) return
  replyOnce(explicitReply, request.to, request.pingId)
}, 50)

// No title is emitted until the test asks for one, so a pane can be held in the
// "no live agent status yet" state some cases depend on. Keyed on mtime rather
// than content so a test can re-emit the SAME title: proving a restored pane
// needed a LIVE frame means sending an idle it already appears to have.
let lastStamp = null
setInterval(() => {
  if (!existsSync(controlPath)) return
  let title
  let stamp
  try {
    stamp = statSync(controlPath).mtimeMs
    if (stamp === lastStamp) return
    title = readFileSync(controlPath, 'utf8').trim()
  } catch {
    return
  }
  if (!title) return
  lastStamp = stamp
  process.stdout.write('\\u001b]0;' + title + '\\u0007')
  log({ event: 'title', title })
}, 50)

setInterval(() => {}, 60_000)
`

export type MailPaneAgent = {
  /** Shell-agnostic command that starts the agent; no trailing carriage return. */
  launchCommand: string
  /** Emit `title` as an OSC title from the live process. */
  setTitle: (title: string) => void
  /** Place one explicit reply request on the test-control channel, not stdin. */
  requestReply: (to: string, pingId: string) => void
  readLedger: () => AgentLedgerEntry[]
  /** Concatenated stdin — what the agent actually received. */
  readStdin: () => string
  hasStarted: () => boolean
  /** Emitted-title count; the readiness signal when a title is re-sent as-is. */
  titleEmitCount: () => number
}

type MailPaneAgentOptions = {
  titleOnStdin?: { needle: string; title: string }
  replyToUserPing?: { cliPath: string; profile: string; text: string }
  explicitReply?: { cliPath: string; profile: string; text: string }
}

// Why worker exit and not a spec's afterAll: Playwright reuses a worker across
// spec files, and a temp dir removed while another spec still polls its ledger
// surfaces as an agent that mysteriously stopped reporting.
const agentDirs: string[] = []
process.once('exit', () => {
  for (const dir of agentDirs) {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** One isolated agent: its own script copy, ledger, and control file. */
export function createMailPaneAgent(options: MailPaneAgentOptions = {}): MailPaneAgent {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'quirky-e2e-mail-agent-'))
  agentDirs.push(dir)
  const scriptPath = path.join(dir, 'agent.cjs')
  const ledgerPath = path.join(dir, 'ledger.jsonl')
  const controlPath = path.join(dir, 'title')
  writeFileSync(scriptPath, AGENT_SOURCE)
  writeFileSync(ledgerPath, '')

  // Why forward slashes: valid for node on Windows and parsed identically by
  // PowerShell, cmd, and POSIX shells, where raw backslashes would be eaten.
  const quote = (value: string): string => `"${value.replaceAll('\\', '/')}"`

  const readLedger = (): AgentLedgerEntry[] => {
    if (!existsSync(ledgerPath)) {
      return []
    }
    return readFileSync(ledgerPath, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as AgentLedgerEntry]
        } catch {
          // A torn final line just means the agent is mid-append; the poll retries.
          return []
        }
      })
  }

  const encodedOptions = Buffer.from(JSON.stringify(options)).toString('base64')

  return {
    launchCommand: `${quote(process.execPath)} ${quote(scriptPath)} ${quote(ledgerPath)} ${quote(controlPath)} ${quote(encodedOptions)}`,
    setTitle: (title: string) => writeFileSync(controlPath, title),
    requestReply: (to, pingId) =>
      writeFileSync(`${controlPath}.reply`, JSON.stringify({ to, pingId }), { flag: 'wx' }),
    readLedger,
    readStdin: () =>
      readLedger()
        .filter((entry) => entry.event === 'stdin')
        .map((entry) => entry.data ?? '')
        .join(''),
    hasStarted: () => readLedger().some((entry) => entry.event === 'start'),
    titleEmitCount: () => readLedger().filter((entry) => entry.event === 'title').length
  }
}
